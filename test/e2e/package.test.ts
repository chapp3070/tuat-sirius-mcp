import { exec } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { NAME, PACKAGE_NAME, VERSION } from "../../src/constants.ts";
import { TOOLS } from "../../src/mcp/server.ts";
import { tempDir } from "../support/app.ts";
import { Child, cleanEnv } from "../support/process.ts";

interface Lock {
  packages: Record<
    string,
    {
      version: string;
      integrity?: string;
      dev?: boolean;
      devOptional?: boolean;
      optional?: boolean;
      optionalDependencies?: Record<string, string>;
    }
  >;
}

interface Packument {
  "dist-tags": { latest: string };
  versions: Record<string, object>;
}

const run = promisify(exec);
const readJson = async (file: string) => JSON.parse(await readFile(file, "utf8"));

/**
 * 本ツールを手元から配る、模擬の配布元。
 * ほかのパッケージはnpmから取り次ぎ、まだ試していない新しい版が出ているように見せる。
 */
async function startRegistry(tarball: string, integrity: string) {
  const manifest = await readJson("package.json");
  const server = createServer(async ({ url = "" }, response) => {
    const send = (body: unknown) => response.setHeader("content-type", "application/json").end(JSON.stringify(body));
    // npmは、名前の中の「/」を「%2f」に変えて尋ねる
    if (decodeURIComponent(url) === `/${PACKAGE_NAME}`) {
      const version = { ...manifest, dist: { tarball: `${origin}/${PACKAGE_NAME}/-/package.tgz`, integrity } };
      send({ name: PACKAGE_NAME, "dist-tags": { latest: VERSION }, versions: { [VERSION]: version } });
    } else if (decodeURIComponent(url) === `/${PACKAGE_NAME}/-/package.tgz`) {
      response.end(await readFile(tarball));
    } else if (url.includes("/-/")) {
      response.writeHead(302, { location: `https://registry.npmjs.org${url}` }).end();
    } else {
      const found = (await (await fetch(`https://registry.npmjs.org${url}`)).json()) as Packument;
      const { latest } = found["dist-tags"];
      const newer = latest.replace(/\d+$/, "999");
      found.versions[newer] = { ...found.versions[latest], version: newer };
      found["dist-tags"].latest = newer;
      send(found);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { origin, close: () => server.close() };
}

it("間接的な依存も、package.json に版を固定して書いている（SEC-07）", async () => {
  // npm 12は、配布物に入れた固定用のファイル（npm-shrinkwrap.json）を読まない。
  const lock: Lock = await readJson("package-lock.json");
  const { dependencies } = await readJson("package.json");
  const installed = Object.entries(lock.packages).filter(([name, p]) => name && !p.dev && !p.devOptional);
  const pinned = installed
    .filter(([, p]) => !p.optional)
    .map(([name, p]) => [name.replace("node_modules/", ""), p.version]);
  expect(Object.fromEntries(pinned)).toEqual(dependencies);
  const optional = installed.filter(([, p]) => p.optional).map(([name]) => name.replace("node_modules/", ""));
  expect(lock.packages["node_modules/@napi-rs/keyring"]?.optionalDependencies).toEqual(
    Object.fromEntries(optional.map((name) => [name, dependencies["@napi-rs/keyring"]])),
  );
});

it("配布元から空のフォルダーに入れると、固定した版だけが入り、起動する（SEC-07、COMPAT-01）", async () => {
  const dir = await tempDir();
  const { stdout } = await run(`npm pack --json --ignore-scripts --pack-destination "${dir}"`);
  const [{ filename, integrity }] = Object.values(JSON.parse(stdout)) as [{ filename: string; integrity: string }];
  const registry = await startRegistry(path.join(dir, filename), integrity);
  try {
    const target = path.join(dir, "target");
    await mkdir(target);
    await writeFile(path.join(target, "package.json"), "{}");
    await run(`npm install --ignore-scripts --no-audit --no-fund --registry=${registry.origin} ${PACKAGE_NAME}`, {
      cwd: target,
    });

    const lock: Lock = await readJson("package-lock.json");
    const { packages }: Lock = await readJson(path.join(target, "node_modules", ".package-lock.json"));
    const own = `node_modules/${PACKAGE_NAME}`;
    for (const [name, { version, integrity }] of Object.entries(packages)) {
      if (name !== own) expect(lock.packages[name], name).toMatchObject({ version, integrity });
    }
    for (const name of Object.keys((await readJson("package.json")).dependencies)) {
      expect(Object.keys(packages)).toContain(`node_modules/${name}`);
    }

    const { stdout: version } = await run(`"${path.join(target, "node_modules", ".bin", NAME)}" --version`);
    expect(version.trim()).toBe(VERSION);
    const child = new Child([path.join(target, own, "dist", "main.js")], cleanEnv(dir));
    await child.initialize();
    child.send({ id: 1, method: "tools/list" });
    expect((await child.reply(1)).result.tools).toHaveLength(TOOLS.length);
    child.end();
    expect(await child.exited).toBe(0);
  } finally {
    registry.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}, 120_000);
