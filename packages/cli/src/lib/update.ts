import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Releases are published as GitHub Release assets. `latest/download/<file>`
// always redirects to the newest non-prerelease release.
const DEFAULT_RELEASE_BASE_URL = "https://github.com/Hirockpaul/owlcode-cli/releases";

export async function updateOwlCode(): Promise<number> {
  const releaseBaseUrl = (
    process.env.OWLCODE_RELEASE_BASE_URL ?? DEFAULT_RELEASE_BASE_URL
  ).replace(/\/$/, "");
  const installerUrl = `${releaseBaseUrl}/latest/download/install.sh`;
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "owlcode-update-"));
  const installerPath = join(temporaryDirectory, "install.sh");

  try {
    console.log("Checking for the latest OwlCode release...");
    const response = await fetch(installerUrl, { redirect: "follow" });
    if (!response.ok) {
      throw new Error(
        `Unable to download the updater (${response.status} ${response.statusText})`,
      );
    }

    await writeFile(installerPath, await response.bytes());
    await chmod(installerPath, 0o700);

    const updater = Bun.spawn(["bash", installerPath], {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      env: process.env,
    });

    return await updater.exited;
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}
