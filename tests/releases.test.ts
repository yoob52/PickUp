import { afterEach, expect, it, vi } from "vitest";
import { getAvailableRelease, repositoryUrl } from "../src/shared/releases";

const tag = "v1.10.0";
const sha256 = "a".repeat(64);
const exe = `PickUp.Setup.${tag.slice(1)}.exe`;
const apk = "app-release.apk";
const asset = (name: string) => ({
  name,
  state: "uploaded",
  digest: `sha256:${sha256}`,
  browser_download_url: `${repositoryUrl}/releases/download/${tag}/${name}`,
});

function release(overrides: Record<string, unknown> = {}) {
  const fetch = vi.fn(async () =>
    Response.json({
      tag_name: tag,
      draft: false,
      prerelease: false,
      assets: [asset(exe), asset(apk)],
      ...overrides,
    }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

it("compares numeric versions and picks the verified installer for this platform", async () => {
  const fetch = release();
  await expect(getAvailableRelease("1.9.99", "windows")).resolves.toMatchObject(
    {
      offer: { version: "1.10.0", action: "install" },
      installer: { url: asset(exe).browser_download_url, sha256 },
    },
  );
  await expect(getAvailableRelease("1.9.99", "android")).resolves.toMatchObject(
    {
      offer: { action: "install" },
      installer: { url: asset(apk).browser_download_url, sha256 },
    },
  );
  expect(fetch).toHaveBeenCalledWith(
    "https://api.github.com/repos/yoob52/PickUp/releases/latest",
    expect.any(Object),
  );
});

it("does not offer current, older, or prerelease builds", async () => {
  release();
  await expect(getAvailableRelease("1.10.0", "windows")).resolves.toBeNull();
  await expect(getAvailableRelease("2.0.0", "android")).resolves.toBeNull();
  release({ prerelease: true });
  await expect(getAvailableRelease("1.9.99", "android")).resolves.toBeNull();
});

it("links to the release when the platform cannot install or the asset is not yet trustworthy", async () => {
  release();
  await expect(getAvailableRelease("1.9.99", "browser")).resolves.toEqual({
    offer: { version: "1.10.0", action: "release" },
    installer: null,
    page: `${repositoryUrl}/releases/tag/${tag}`,
  });
  release({
    assets: [
      {
        ...asset(apk),
        browser_download_url: "https://example.com/app-release.apk",
      },
    ],
  });
  await expect(getAvailableRelease("1.9.99", "android")).resolves.toMatchObject(
    {
      offer: { action: "release" },
      installer: null,
    },
  );
  release({ assets: [{ ...asset(exe), digest: null }] });
  await expect(getAvailableRelease("1.9.99", "windows")).resolves.toMatchObject(
    {
      offer: { action: "release" },
      installer: null,
    },
  );
});

it("does not report being up to date when GitHub rejects the request", async () => {
  release().mockResolvedValue(new Response(null, { status: 403 }));
  await expect(getAvailableRelease("1.9.99", "windows")).rejects.toThrow(
    "update-check-failed",
  );
});

it("uses the Windows checksum manifest when GitHub reports a secondary rate limit only in JSON", async () => {
  release()
    .mockResolvedValueOnce(
      Response.json(
        { message: "You have exceeded a secondary rate limit." },
        { status: 403, headers: { "x-ratelimit-remaining": "42" } },
      ),
    )
    .mockResolvedValueOnce(
      new Response(`${sha256}  PickUp Setup 1.10.0.exe\n`),
    );
  await expect(getAvailableRelease("1.9.99", "windows")).resolves.toMatchObject(
    {
      offer: { version: "1.10.0", action: "install" },
      installer: { url: asset(exe).browser_download_url, sha256 },
    },
  );
});

it("does not use the Windows checksum manifest for an unrelated JSON 403", async () => {
  const fetch = release().mockResolvedValueOnce(
    Response.json(
      {
        message: "Forbidden",
        documentation_url: "https://example.com/rate limit",
      },
      { status: 403, headers: { "x-ratelimit-remaining": "42" } },
    ),
  );
  await expect(getAvailableRelease("1.9.99", "windows")).rejects.toThrow(
    "update-check-failed",
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("does not offer the same version from the Windows checksum manifest", async () => {
  release()
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(
      new Response(`${sha256}  PickUp Setup 1.10.0.exe\n`),
    );
  await expect(getAvailableRelease("1.10.0", "windows")).resolves.toBeNull();
});

it("rejects a Windows checksum manifest without exactly one versioned installer", async () => {
  release()
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(
      new Response(
        `${sha256}  PickUp Setup 1.10.0.exe\n${sha256}  PickUp Setup 1.10.1.exe\n`,
      ),
    );
  await expect(getAvailableRelease("1.9.99", "windows")).rejects.toThrow(
    "update-check-failed",
  );
});
