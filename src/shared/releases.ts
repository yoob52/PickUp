import { z } from "zod";

export const repositoryUrl = "https://github.com/yoob52/PickUp";
export const latestReleaseUrl = `${repositoryUrl}/releases/latest`;
export const updateDownloadStalledMessage =
  "下载长时间没有响应，已停止，请重试。";
const latestReleaseApi =
  "https://api.github.com/repos/yoob52/PickUp/releases/latest";
const latestWindowsChecksums = `${latestReleaseUrl}/download/SHA256SUMS.txt`;
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const digestPattern = /^sha256:([a-f0-9]{64})$/;
const windowsChecksumPattern =
  /^([a-f0-9]{64}) {2}PickUp Setup (\d+\.\d+\.\d+)\.exe$/;

const releaseSchema = z.object({
  tag_name: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  assets: z.array(
    z.object({
      name: z.string(),
      state: z.string(),
      browser_download_url: z.string(),
      digest: z.string().nullish(),
    }),
  ),
});

export type UpdateOffer = {
  version: string;
  action: "download" | "restart" | "install" | "release";
};

type Installer = { url: string; sha256: string };
export type FetchRelease = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

export type AvailableRelease = {
  offer: UpdateOffer;
  page: string;
  installer: Installer | null;
};

function isNewer(version: string, currentVersion: string): boolean {
  const current = versionPattern.exec(currentVersion.split("-")[0]);
  const next = versionPattern.exec(version);
  if (!current || !next) throw new Error("invalid-update-version");
  for (let i = 1; i <= 3; i++) {
    const difference = BigInt(next[i]) - BigInt(current[i]);
    if (difference !== 0n) return difference > 0n;
  }
  return currentVersion.includes("-");
}

function windowsInstallerName(version: string): string {
  return `PickUp.Setup.${version}.exe`;
}

async function getWindowsReleaseFromChecksums(
  current: string,
  fetchRelease: FetchRelease,
): Promise<AvailableRelease | null> {
  const response = await fetchRelease(latestWindowsChecksums, {
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("update-check-failed");
  const matches = (await response.text())
    .split(/\r?\n/)
    .map((line) => windowsChecksumPattern.exec(line))
    .filter((match) => match !== null);
  if (matches.length !== 1 || !versionPattern.test(matches[0][2]))
    throw new Error("update-check-failed");
  const [, sha256, version] = matches[0];
  if (!isNewer(version, current)) return null;
  return {
    offer: { version, action: "install" },
    page: `${repositoryUrl}/releases/tag/v${version}`,
    installer: {
      url: `${repositoryUrl}/releases/download/v${version}/${windowsInstallerName(version)}`,
      sha256,
    },
  };
}

async function isGitHubRateLimited(response: Response): Promise<boolean> {
  if (response.status === 429) return true;
  if (response.status !== 403) return false;
  if (
    response.headers.get("x-ratelimit-remaining") === "0" ||
    response.headers.has("retry-after")
  )
    return true;
  try {
    const body: unknown = await response.json();
    const error = z.object({ message: z.string() }).safeParse(body);
    return error.success && /\brate limit\b/i.test(error.data.message);
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

export async function getAvailableRelease(
  current: string,
  platform: "windows" | "android" | "browser",
  fetchRelease: FetchRelease = fetch,
): Promise<AvailableRelease | null> {
  const response = await fetchRelease(latestReleaseApi, {
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    if (platform === "windows" && (await isGitHubRateLimited(response)))
      return getWindowsReleaseFromChecksums(current, fetchRelease);
    throw new Error("update-check-failed");
  }
  const release = releaseSchema.parse(await response.json());
  const version = release.tag_name.slice(1);
  if (
    release.draft ||
    release.prerelease ||
    !release.tag_name.startsWith("v") ||
    !versionPattern.test(version) ||
    !isNewer(version, current)
  )
    return null;

  const name =
    platform === "windows"
      ? windowsInstallerName(version)
      : platform === "android"
        ? "app-release.apk"
        : null;
  const url = `${repositoryUrl}/releases/download/v${version}/${name}`;
  const asset =
    name &&
    release.assets.find(
      (asset) =>
        asset.name === name &&
        asset.state === "uploaded" &&
        asset.browser_download_url === url,
    );
  const sha256 = asset && asset.digest && digestPattern.exec(asset.digest)?.[1];
  return {
    offer: { version, action: sha256 ? "install" : "release" },
    page: `${repositoryUrl}/releases/tag/v${version}`,
    installer: sha256 ? { url, sha256 } : null,
  };
}
