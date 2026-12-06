import { createFileRoute } from "@tanstack/react-router";
import { ConsolePageGuard } from "@/components/ConsolePageGuard";
import { FileBoxScreen } from "@/components/FileBoxScreen";

export const Route = createFileRoute("/zillionaire/file-box")({
  component: ZillionaireFileBoxRoute,
  head: () => ({
    meta: [
      { title: "File Box | BQ SQWAD TV Zillionaire" },
      {
        name: "description",
        content:
          "Every uploaded video in one place, stored once and reused instead of re-uploaded.",
      },
      { name: "robots", content: "noindex, nofollow, noarchive" },
    ],
  }),
});

function ZillionaireFileBoxRoute() {
  return (
    <ConsolePageGuard
      role="zillionaire"
      requiredModules={["content", "video"]}
      title="File Box"
      description="Every uploaded video in one place."
    >
      {({ token, account, onLock }) => (
        <FileBoxScreen
          consoleType="zillionaire"
          token={token}
          account={account}
          {...(onLock ? { onLock } : {})}
        />
      )}
    </ConsolePageGuard>
  );
}
