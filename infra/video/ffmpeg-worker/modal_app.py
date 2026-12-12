"""Modal deployment for the existing BQ SQWAD TV FFmpeg queue worker.

Firestore remains the queue authority. This file only wakes and executes the
existing signed worker routes; it does not add a queue or a second worker.
"""
from __future__ import annotations

import hmac
import os
from pathlib import Path

import modal
from fastapi import HTTPException, Request

HERE = Path(__file__).resolve().parent
APP_NAME = "bq-sqwad-tv-video-worker"
SECRET_NAME = "bq-sqwad-tv-worker"

# Keep all compute sizing in one place so resource changes are reviewable.
MODAL_RESOURCE_CONFIG = {
    "poll": {"cpu": 0.25, "memory": 512, "timeout": 90, "max_containers": 1},
    "standard": {"cpu": 4, "memory": 8192, "timeout": 10_800, "max_containers": 10},
    "copy": {"cpu": 0.5, "memory": 1024, "timeout": 3600, "max_containers": 1},
    "maintenance": {"cpu": 0.5, "memory": 512, "timeout": 1800, "max_containers": 1},
    "wake": {"timeout": 30, "max_containers": 1},
}

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg", "libglib2.0-0")
    .pip_install("fastapi", "nudenet==3.4.2")
    # Warm the bundled nudity model at build time so jobs don't pay for it.
    .run_commands("python -c \"from nudenet import NudeDetector; NudeDetector()\"")
    .workdir("/app")
    .add_local_file(str(HERE / "runner.py"), remote_path="/app/runner.py")
    .add_local_file(str(HERE / "transcode.py"), remote_path="/app/transcode.py")
)

app = modal.App(APP_NAME)
worker_secret = modal.Secret.from_name(SECRET_NAME)


@app.function(
    image=image,
    secrets=[worker_secret],
    # Uploads wake the worker instantly, so this fallback only needs to run every 5 minutes.
    # Polling every minute used up the Firestore daily read quota.
    schedule=modal.Period(seconds=300),
    **MODAL_RESOURCE_CONFIG["poll"],
)
def poll_firestore_queue() -> None:
    """Fallback poll every 5 minutes; each invocation exits as soon as the queue is empty."""
    import runner

    try:
        runner.signed_request("POST", "/api/public/v1/worker/maintenance/schedule-wallet-holds", {})
    except Exception:
        # The next poll retries the idempotent expiry scheduler.
        print("Wallet hold expiry sweep could not be scheduled.", flush=True)

    # Fill every free transcode slot on each poll. The server refuses claims once all slots
    # are busy, so a spawned job never waits in Modal long enough for its lease to lapse.
    for _ in range(int(MODAL_RESOURCE_CONFIG["standard"]["max_containers"])):
        try:
            response = runner.signed_request("POST", "/api/public/v1/worker/jobs/claim", {})
        except RuntimeError as error:
            # The website or its database is briefly unavailable (for example a 502 while the
            # daily database quota is used up). Queued titles stay queued and the next poll, or the
            # next upload wake-up, claims them, so this is logged instead of failing the run.
            print("Job claim skipped this poll:", str(error)[:200], flush=True)
            break
        job = response.get("job")
        if not job:
            if response.get("atCapacity"):
                print("All transcode slots are busy; waiting for one to finish.", flush=True)
            if response.get("paused"):
                print("Video queue paused:", response.get("reason"), flush=True)
            skipped = response.get("skipped") or []
            if skipped:
                print(
                    "Queued titles could not start:",
                    ", ".join(f"{item.get('assetId')}={item.get('code')}" for item in skipped[:10]),
                    flush=True,
                )
            break
        print("Starting transcode for", job.get("assetId"), flush=True)
        transcode_claimed_job.spawn(job)

    # Maintenance must never stop film processing: a failure here is logged, not raised.
    try:
        maintenance = runner.signed_request("POST", "/api/public/v1/worker/maintenance/claim", {})
    except Exception as error:
        print("Maintenance claim failed:", str(error)[:200], flush=True)
        return
    task = maintenance.get("task") or (maintenance if maintenance.get("taskId") else None)
    if task:
        run_maintenance_task.spawn(task)


@app.function(
    image=image,
    secrets=[worker_secret],
    **MODAL_RESOURCE_CONFIG["maintenance"],
)
def run_maintenance_task(task: dict) -> None:
    import runner

    runner.process_maintenance_task(task)


@app.function(
    image=image,
    secrets=[worker_secret],
    **MODAL_RESOURCE_CONFIG["standard"],
)
def transcode_claimed_job(job: dict) -> None:
    """Execute one job from the existing Firestore queue."""
    import runner

    asset_id = str(job.get("assetId", "unknown"))
    job["modalCores"] = float(MODAL_RESOURCE_CONFIG["standard"]["cpu"])
    job["modalMemoryGiB"] = float(MODAL_RESOURCE_CONFIG["standard"]["memory"]) / 1024
    # Use every core this container has; the encode finishes proportionally faster.
    os.environ.setdefault("FFMPEG_THREADS", str(int(MODAL_RESOURCE_CONFIG["standard"]["cpu"])))
    try:
        runner.process_job(job)
    except Exception:
        try:
            runner.signed_request(
                "POST",
                f"/api/public/v1/worker/jobs/{asset_id}/fail",
                {
                    "claimToken": job["claimToken"],
                    "errorCode": "WORKER_PROCESSING_FAILED",
                },
            )
        except Exception:
            # Lease recovery remains the final safety net.
            pass
        raise


@app.function(
    image=image,
    secrets=[worker_secret],
    schedule=modal.Period(seconds=86400),
    **MODAL_RESOURCE_CONFIG["maintenance"],
)
def rebuild_storage_pool_index() -> None:
    """Refresh compact destination shards and shared capacity summaries nightly."""
    import runner

    # Refreshing hundreds of storage locations can take longer than a normal 30-second call.
    runner.signed_request("POST", "/api/public/v1/worker/maintenance/rebuild-pool", {}, timeout=300)


@app.function(
    image=image,
    secrets=[worker_secret],
    schedule=modal.Period(seconds=604800),
    **MODAL_RESOURCE_CONFIG["maintenance"],
)
def schedule_storage_maintenance() -> None:
    """Queue one bounded health-and-usage sweep per registered storage location weekly."""
    import runner

    runner.signed_request("POST", "/api/public/v1/worker/maintenance/schedule", {})


@app.function(image=image, secrets=[worker_secret], **MODAL_RESOURCE_CONFIG["maintenance"])
def diagnose_uploads() -> dict:
    """Run the website's end-to-end upload check (safe facts only: hosts, status codes, states)."""
    import runner

    return runner.signed_request("POST", "/api/public/v1/worker/diagnostics/uploads", {})


@app.function(image=image, secrets=[worker_secret], **MODAL_RESOURCE_CONFIG["wake"])
@modal.fastapi_endpoint(method="POST")
def wake(request: Request) -> dict:
    """Secured, short-lived wake hook called when a source upload is queued."""
    expected = os.environ.get("MODAL_WAKE_SECRET", "")
    supplied = request.headers.get("authorization", "")
    if not expected or len(expected) < 32 or not hmac.compare_digest(supplied, "Bearer " + expected):
        raise HTTPException(status_code=401, detail="Unauthorized")
    poll_firestore_queue.spawn()
    return {"accepted": True}

