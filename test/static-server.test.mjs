import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import net from "node:net";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

async function findFreePort() {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  await new Promise((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
  return port;
}

async function startServer() {
  const port = await findFreePort();
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: ROOT,
    env: {
      ...process.env,
      ELEVEN_LABS_API_KEY: "",
      PORT: String(port),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`server did not start:\n${output}`));
    }, 3000);

    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`server exited early: ${code ?? signal}\n${output}`));
    });

    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.includes(`http://localhost:${port}`)) {
        clearTimeout(timer);
        resolve();
      }
    });

    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
  });

  return { baseUrl: `http://127.0.0.1:${port}`, child };
}

async function stopServer(child) {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([
    once(child, "exit"),
    delay(500).then(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    }),
  ]);
}

test("serves browser assets without exposing adjacent project files", async (t) => {
  const { baseUrl, child } = await startServer();
  t.after(() => stopServer(child));

  for (const pathname of ["/", "/styles.css", "/game.js", "/voice.js"]) {
    const res = await fetch(`${baseUrl}${pathname}`);
    assert.equal(res.status, 200, pathname);
  }

  for (const pathname of ["/.env.example", "/package.json", "/server.mjs"]) {
    const res = await fetch(`${baseUrl}${pathname}`);
    assert.equal(res.status, 404, pathname);
  }
});
