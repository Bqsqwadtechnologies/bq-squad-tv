import { getWebAuthHeaders } from "@/lib/firebase-web-auth";

/**
 * Opens a receipt's printable document in a new tab. The receipt endpoint needs the
 * signed-in owner's token, which a plain link cannot send, so fetch it and show the result.
 */
export async function openReceiptDocument(token: string, receiptId: string): Promise<void> {
  // Open the tab straight away so the browser treats it as part of the click.
  const tab = window.open("", "_blank");
  try {
    const headers = await getWebAuthHeaders(token);
    const response = await fetch(
      `/api/public/v1/zillionaire/receipts/${encodeURIComponent(receiptId)}/pdf`,
      { headers },
    );
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { message?: string } | null;
      throw new Error(body?.message || `Could not open the receipt (HTTP ${response.status}).`);
    }
    const blob = new Blob([await response.text()], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    if (tab) tab.location.href = url;
    else window.location.href = url;
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (error) {
    tab?.close();
    throw error;
  }
}

export async function resendReceiptEmail(
  token: string,
  receiptId: string,
): Promise<{ receiptNumber?: string; sentTo?: string }> {
  const headers = await getWebAuthHeaders(token);
  const response = await fetch(
    `/api/public/v1/zillionaire/receipts/${encodeURIComponent(receiptId)}/resend`,
    { method: "POST", headers },
  );
  const data = (await response.json().catch(() => ({}))) as {
    receiptNumber?: string;
    sentTo?: string;
    message?: string;
    error?: string;
  };
  if (!response.ok) throw new Error(data.message || data.error || "Could not resend the receipt.");
  return data;
}
