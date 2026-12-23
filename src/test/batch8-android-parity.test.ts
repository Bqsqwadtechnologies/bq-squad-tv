import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

describe("Batch 8: Web and Android Parity", () => {
  const androidAppPath = path.resolve(
    process.cwd(),
    "android/app/src/main/java/com/bqsqwad/tv/ui/BqSqwadTvApp.kt",
  );
  const browseScreensPath = path.resolve(
    process.cwd(),
    "android/app/src/main/java/com/bqsqwad/tv/ui/screens/BrowseScreens.kt",
  );
  const walletScreenPath = path.resolve(
    process.cwd(),
    "android/app/src/main/java/com/bqsqwad/tv/ui/screens/WalletScreen.kt",
  );
  const signInScreenPath = path.resolve(
    process.cwd(),
    "android/app/src/main/java/com/bqsqwad/tv/ui/screens/SignInScreen.kt",
  );

  it("keeps the studio and console hub out of the viewer app", () => {
    const browseSource = fs.readFileSync(browseScreensPath, "utf-8");
    const appSource = fs.readFileSync(androidAppPath, "utf-8");
    expect(browseSource).not.toContain("Studio & dashboards");
    expect(appSource).not.toContain('composable("consoles")');
    expect(
      fs.existsSync(
        path.resolve(
          process.cwd(),
          "android/app/src/main/java/com/bqsqwad/tv/ui/screens/ConsolesScreen.kt",
        ),
      ),
    ).toBe(false);
  });

  it("sends Back and Home through one safe path and gates Settings and Downloads behind sign-in", () => {
    const appSource = fs.readFileSync(androidAppPath, "utf-8");
    expect(appSource).toContain("fun goHome()");
    expect(appSource).toContain("fun goBack()");
    expect(appSource).toContain("onClick = { goTab(tab.route) }");
    expect(appSource).not.toContain("onBack = { nav.popBackStack() }");
    expect(appSource).not.toContain("onExit = { nav.popBackStack() }");
    expect(appSource).toMatch(/composable\("settings"\) \{\s+SignInGate/);
    expect(appSource).toMatch(/composable\("downloads"\) \{\s+SignInGate/);
  });

  it("ensures BqSqwadTvApp defines composables for all essential views including history, notifications, and wallet", () => {
    const appSource = fs.readFileSync(androidAppPath, "utf-8");
    expect(appSource).toContain('composable("history")');
    expect(appSource).toContain('composable("notifications")');
    expect(appSource).toContain('composable("wallet")');
    expect(appSource).toContain('composable("library")');
    expect(appSource).toContain('composable("live")');
    expect(appSource).toContain('composable("downloads")');
  });

  it("ensures Account and Settings screens provide account deletion and legal navigation", () => {
    const browseSource = fs.readFileSync(browseScreensPath, "utf-8");
    expect(browseSource).toContain("https://tv.bqsqwad.com/account-deletion");
    expect(browseSource).toContain("https://tv.bqsqwad.com/legal/terms");
    expect(browseSource).toContain("https://tv.bqsqwad.com/legal/privacy-policy");
  });

  it("ensures WalletScreen provides back navigation and balance synchronization messaging", () => {
    const walletSource = fs.readFileSync(walletScreenPath, "utf-8");
    expect(walletSource).toContain("TextButton(onClick = onBack)");
    // Store name comes from the build (Google Play or Amazon Appstore).
    expect(walletSource).toContain('"Top up with " + manager.storeName');
  });

  it("ensures SignInScreen provides Google sign-in fallback and legal consent checkboxes", () => {
    const signInSource = fs.readFileSync(signInScreenPath, "utf-8");
    expect(signInSource).toContain("Continue with Google");
    expect(signInSource).toContain("Google sign-in unavailable. Tap to retry.");
    expect(signInSource).toContain("Terms of service");
    expect(signInSource).toContain("Privacy notice");
  });
});
