import { createFileRoute } from "@tanstack/react-router";
import { ConsolePageGuard } from "@/components/ConsolePageGuard";
import { FileBoxScreen } from "@/components/FileBoxScreen";

export const Route = createFileRoute("/producer/file-box")({
  component: ProducerFileBoxRoute,
  head: () => ({
    meta: [
      { title: "File Box | BQ SQWAD TV Producer" },
      {
        name: "description",
        content: "All your uploaded videos, stored once and reused instead of re-uploaded.",
      },
      { name: "robots", content: "noindex, nofollow, noarchive" },
    ],
  }),
});

function ProducerFileBoxRoute() {
  return (
    <ConsolePageGuard role="producer">
      {({ token, account, onLock }) => (
        <FileBoxScreen
          consoleType="producer"
          token={token}
          account={account}
          {...(onLock ? { onLock } : {})}
        />
      )}
    </ConsolePageGuard>
  );
}
