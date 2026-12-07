"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "popup.html"), "utf8");
const js = fs.readFileSync(path.join(root, "popup.js"), "utf8");
const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
const references = [...js.matchAll(/document\.getElementById\("([^"]+)"\)/g)].map((match) => match[1]);

for (const id of references) {
  assert(ids.has(id), `popup.js refers to missing popup.html element: #${id}`);
}

assert.match(html, /id="notification-result"[^>]*role="status"/);
assert.match(js, /notificationResult\.replaceChildren\(heading, paragraph\)/);
console.log(`Popup: all ${references.length} JavaScript element references exist; diagnostic section available.`);

async function testPopupLifecycle() {
  const vm = require("node:vm");
  const nodes = new Map();
  const events = {};
  const node = () => ({
    hidden: true, textContent: "", dataset: {},
    append() {}, replaceChildren() {}, setAttribute() {}, addEventListener() {},
    classList: { toggle() {} }
  });
  const document = {
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, node());
      return nodes.get(id);
    },
    querySelectorAll() { return []; },
    createElement: node,
    createDocumentFragment: node
  };
  const makeTab = (id, key, title, enabled = false, phase = "idle") => ({ id, key, title, enabled, phase });
  const alpha = makeTab(2, "chat:A", "Alpha");
  const beta = makeTab(1, "chat:B", "Beta", true, "ready");
  const duplicate = makeTab(3, "chat:A", "Alpha", true, "running");
  let current = [beta, alpha, duplicate];
  let pending;
  let delayNext = false;
  const chrome = {
    runtime: {
      sendMessage() {
        const response = { tabs: current.slice(), showTitles: false, soundEnabled: true };
        if (delayNext) {
          delayNext = false;
          return new Promise((resolve) => { pending = () => resolve(response); });
        }
        return Promise.resolve(response);
      }
    },
    tabs: Object.fromEntries(["onRemoved", "onUpdated", "onCreated"].map((name) =>
      [name, { addListener(fn) { events[name] = fn; } }]))
  };
  const context = vm.createContext({
    document, chrome, setInterval() {}, systemNotificationHelp: () => ({}),
    detectNotificationPlatform: async () => ({})
  });
  vm.runInContext(js, context);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const read = (expression) => JSON.parse(JSON.stringify(vm.runInContext(expression, context)));
  const titles = () => read("visibleChats(latest.tabs).map(tab => tab.title)");
  await settle();
  assert.deepEqual(titles(), ["Alpha", "Beta"]);
  assert.equal(read("visibleChats(latest.tabs)[0].phase"), "running");
  current = [{ ...beta, enabled: false, active: true }, { ...alpha, enabled: true }, duplicate];
  await vm.runInContext("refresh()", context);
  assert.deepEqual(titles(), ["Alpha", "Beta"]);
  delayNext = true;
  const oldRefresh = vm.runInContext("refresh()", context);
  current = current.filter((tab) => tab.id !== 2);
  events.onRemoved(2);
  assert.deepEqual(titles(), ["Alpha", "Beta"]);
  current = current.filter((tab) => tab.id !== 3);
  events.onRemoved(3);
  assert.deepEqual(titles(), ["Beta"]);
  pending();
  await oldRefresh;
  await settle();
  assert.deepEqual(titles(), ["Beta"]);
  current.push(makeTab(4, "chat:A", "Alpha", true));
  events.onCreated();
  await settle();
  assert.deepEqual(titles(), ["Alpha", "Beta"]);
  current = [current[0]];
  events.onUpdated(4, { url: "https://example.com" });
  await settle();
  assert.deepEqual(titles(), ["Beta"]);
  console.log("Popup: alphabetical order, duplicate tabs, closure during refresh and reopening OK");
}

testPopupLifecycle().catch((error) => { console.error(error); process.exitCode = 1; });
