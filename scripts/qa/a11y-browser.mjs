import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

async function serve(route) {
  const { origin, pathname } = new URL(route.request().url());
  if (origin !== "http://localhost") return route.abort();
  if (["/login", "/conversas"].includes(pathname)) {
    return route.fulfill({ path: ".next/server/app" + pathname + ".html", contentType: "text/html" });
  }
  if (pathname === "/api/conversations/upload") {
    return route.fulfill({ json: { data: { id: "demo", title: "Conversa de teste" } } });
  }
  if (pathname.startsWith("/api/")) return route.fulfill({ json: { data: [], total: 0 } });
  if (pathname.startsWith("/_next/static/")) return route.fulfill({ path: ".next/" + pathname.slice(7) });
  return route.abort();
}

async function audit(page, screen) {
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = await page.evaluate(async () =>
    (await window.axe.run()).violations.map(({ id, nodes }) => [id, nodes.map(node => node.target)]));
  assert.deepEqual(violations, [], screen + ": " + JSON.stringify(violations));
}

async function focused(locator) {
  await locator.page().waitForFunction(element => element === document.activeElement, await locator.elementHandle());
}

async function check(page) {
  page.setDefaultTimeout(6000);
  let pickerCount = 0;
  page.on("filechooser", () => { pickerCount += 1; });
  await page.route("**/*", serve);
  await page.goto("http://localhost/login?error=access");
  await page.getByRole("alert").filter({ hasText: "não possui acesso" }).waitFor();
  await audit(page, "Login");
  await page.keyboard.press("Tab");
  await focused(page.getByLabel("E-mail corporativo"));
  await page.keyboard.press("Tab");
  await focused(page.getByLabel("Senha"));

  await page.goto("http://localhost/conversas");
  await page.getByRole("heading", { name: "Nenhuma conversa encontrada", level: 2 }).waitFor();
  await audit(page, "Conversas");
  const trigger = page.getByRole("button", { name: "Nova Conversa", exact: true });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Nova Conversa" });
  const close = dialog.getByRole("button", { name: "Fechar nova conversa" });
  const choose = dialog.getByRole("button", { name: /Arraste um arquivo.*txt.*json/ });
  await focused(close);
  await page.keyboard.press("Tab");
  await focused(choose);
  await page.keyboard.press("Tab");
  await focused(close);
  await page.keyboard.press("Shift+Tab");
  await focused(choose);
  for (const [name, mimeType] of [["x.pdf", "application/pdf"], ["x.txt", "text/plain"]]) {
    const chooser = page.waitForEvent("filechooser");
    await page.keyboard.press("Enter");
    await (await chooser).setFiles({ name, mimeType, buffer: Buffer.from("Teste") });
    if (name === "x.pdf") {
      await dialog.getByRole("alert").filter({ hasText: "Formato inválido" }).waitFor();
      await focused(choose);
      await audit(page, "Arquivo inválido");
    }
  }

  assert.equal(pickerCount, 2);
  const metadata = page.getByRole("dialog", { name: "Informações da Conversa" });
  await focused(metadata.getByLabel(/Título/));
  assert.match(await metadata.ariaSnapshot(), /button "Não classificada" \[pressed\]/i);
  await audit(page, "Metadados");
  await page.keyboard.press("Escape");
  await focused(trigger);
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  args: ["--disable-background-networking", "--disable-sync", "--host-resolver-rules=MAP * ~NOTFOUND"],
});
try {
  for (const width of [1366, 375]) {
    const page = await browser.newPage({ viewport: { width, height: 768 }, serviceWorkers: "block" });
    await check(page);
    console.log("PASS", width, "px, teclado, árvore e axe-core");
    await page.close();
  }
} finally {
  await browser.close();
}
