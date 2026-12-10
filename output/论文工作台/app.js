"use strict";

const byId = id => document.getElementById(id);
const key = "agv-thesis-workbench.v1";
const defaultSection = "o-geometry";
const typeNames = { text: "笔记", formula: "公式", reference: "来源" };
let doc, activeSection, revision = null, usingDisk = false, blocked = false;
let generation = 0, written = 0, sending = false, recovery = null, fileBase = null;
let entryEdit = null, sectionEdit = null, toastTimer;

function build(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function button(text, cls, onClick) {
  const el = build("button", cls, text);
  el.type = "button";
  el.addEventListener("click", onClick);
  return el;
}

function localRead(suffix) {
  try { return JSON.parse(localStorage.getItem(key + suffix) ?? "null"); }
  catch { return null; }
}

function localWrite(suffix, value) {
  try {
    if (value === null) localStorage.removeItem(key + suffix);
    else localStorage.setItem(key + suffix, JSON.stringify(value));
    return true;
  } catch { return false; }
}

function announce(message) {
  const toast = byId("toast");
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3200);
}

function status(message, kind = "") {
  byId("save-state").textContent = message;
  byId("save-indicator").className = "save-dot " + kind;
}

function validate(notes) {
  const seen = new Set();
  function needId(id) {
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(id) || seen.has(id)) throw new Error("记录编号无效或重复");
    seen.add(id);
    return id;
  }
  function plain(value = "", charLimit = 180000) {
    if (typeof value !== "string" || value.length > charLimit) throw new Error("文字字段格式无效或过长");
    return value;
  }
  function title(value) {
    const str = plain(value, 220).trim();
    if (!str) throw new Error("缺少标题");
    return str;
  }
  if (!Array.isArray(notes?.chapters) || !notes.chapters.length || notes.chapters.length > 50) throw new Error("缺少论文章节");
  return {
    appliedContentUpdates: Array.isArray(notes.appliedContentUpdates)
      ? [...new Set(notes.appliedContentUpdates.filter(id => typeof id === "string"))]
      : [],
    chapters: notes.chapters.map(chapter => {
      if (!Array.isArray(chapter.sections) || !chapter.sections.length) throw new Error("章节缺少小节");
      return {
        id: needId(chapter.id),
        title: title(chapter.title),
        description: plain(chapter.description),
        sections: chapter.sections.map(section => {
          if (!Array.isArray(section.blocks)) throw new Error("小节记录格式无效");
          return {
            id: needId(section.id),
            title: title(section.title),
            description: plain(section.description),
            blocks: section.blocks.map(record => {
              if (!Object.hasOwn(typeNames, record.type)) throw new Error("记录类型无效");
              const block = {
                id: needId(record.id),
                type: record.type,
                title: title(record.title),
                text: plain(record.text)
              };
              if (block.type === "formula") block.latex = plain(record.latex);
              if (block.type === "reference") block.url = plain(record.url, 1500);
              return block;
            })
          };
        })
      };
    })
  };
}

function addBuiltInNotes(notes) {
  const update = window.THESIS_CONTENT_UPDATE;
  if (!update || notes.appliedContentUpdates.includes(update.id)) return false;

  const chapters = new Map(notes.chapters.map(chapter => [chapter.id, chapter]));
  const sections = new Map(notes.chapters.flatMap(chapter => chapter.sections).map(section => [section.id, section]));
  const ids = new Set([...chapters.keys(), ...sections.keys()]);
  for (const section of sections.values()) {
    for (const block of section.blocks) ids.add(block.id);
  }

  for (const { chapter: chapterId, before, ...entry } of update.sections) {
    const chapter = chapters.get(chapterId);
    if (!chapter || ids.has(entry.id)) continue;
    const section = structuredClone(entry);
    section.blocks = section.blocks.filter(block => addNewId(block.id));
    addNewId(section.id);
    const position = chapter.sections.findIndex(item => item.id === before);
    if (position < 0) chapter.sections.push(section);
    else chapter.sections.splice(position, 0, section);
    sections.set(section.id, section);
  }
  for (const entry of update.add) {
    const section = sections.get(entry.section);
    if (section) section.blocks.push(...entry.blocks.filter(block => addNewId(block.id)).map(block => structuredClone(block)));
  }
  notes.appliedContentUpdates.push(update.id);
  return true;

  function addNewId(id) {
    if (ids.has(id)) return false;
    ids.add(id);
    return true;
  }
}

function findSection(id) {
  for (const chapter of doc.chapters) {
    const section = chapter.sections.find(item => item.id === id);
    if (section) return { chapter, section };
  }
  return null;
}

function chooseSection(id, blockId) {
  if (!findSection(id)) return;
  activeSection = id;
  localWrite(".selection", id);
  render();
  if (blockId) requestAnimationFrame(() => focusRecord(blockId));
  else window.scrollTo({ top: 0, behavior: "instant" });
}

function current() {
  return findSection(activeSection);
}

function navTitle(chapter) {
  return chapter.title.replace(/^[一二三四五六七八九十]+[、.．]s*/, "");
}

function renderNavigation() {
  const { chapter: selected, section: chosen } = current();
  byId("chapter-count").textContent = doc.chapters.length + " 章";
  byId("chapters").replaceChildren(...doc.chapters.map((chapter, index) => {
    const entry = build("div", "chapter");
    const tab = button("", "chapter-tab", () => {
      if (chapter.id !== selected.id) chooseSection(chapter.sections[0].id);
    });
    tab.setAttribute("aria-expanded", String(chapter.id === selected.id));
    tab.append(build("span", "chapter-num", String(index + 1).padStart(2, "0")), build("span", "", navTitle(chapter)));
    entry.append(tab);
    if (chapter.id === selected.id) {
      const list = build("div", "section-list");
      for (const section of chapter.sections) {
        const item = button(section.title, "section-tab", () => chooseSection(section.id));
        if (section.id === chosen.id) item.setAttribute("aria-current", "page");
        list.append(item);
      }
      list.append(button("+ 新建小节", "add-section", () => editSection(true)));
      entry.append(list);
    }
    return entry;
  }));
}

function cleanLatex(value) {
  const t = value.trim();
  for (const [left, right] of [["$$", "$$"], ["\\[", "\\]"], ["\\(", "\\)"], ["$", "$"]]) {
    if (t.length > left.length + right.length && t.startsWith(left) && t.endsWith(right)) {
      return t.slice(left.length, -right.length).trim();
    }
  }
  return t;
}

function showMath(el, latex) {
  el.replaceChildren();
  const formula = cleanLatex(latex);
  if (!formula) {
    el.append(build("span", "math-raw", "在上方输入 LaTeX 查看公式。"));
    return;
  }
  try {
    if (!window.katex) throw new Error("无法加载公式预览");
    el.innerHTML = window.katex.renderToString(formula, {
      displayMode: true,
      output: "mathml",
      trust: false,
      throwOnError: true,
      maxExpand: 800,
      maxSize: 25
    });
  } catch (error) {
    el.append(build("span", "math-error", String(error.message).slice(0, 165)), build("code", "math-raw", latex));
  }
}

async function copyText(content, message) {
  try {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(content);
        announce(message);
        return;
      } catch {}
    }
    const field = build("textarea", "sr-only");
    field.value = content;
    const stack = document.querySelector("dialog[open]") ?? document.body;
    stack.append(field);
    field.select();
    let copied;
    try { copied = document.execCommand("copy"); }
    finally { field.remove(); }
    if (!copied) throw new Error("相应浏览器未开放写入剪贴板");
    announce(message);
  } catch {
    announce("复制受限，可打开记录并选中源码手动复制");
  }
}

function referenceHref(url) {
  try {
    if (/^[A-Za-z]:[\\/]/.test(url) && location.protocol === "file:") {
      return "file:///" + url.replaceAll("\\", "/").split("/").map((part,index) => index ? encodeURIComponent(part) : part).join("/");
    }
    const link = new URL(url);
    if (["http:", "https:"].includes(link.protocol)) return link.href;
    if (link.protocol === "file:" && location.protocol === "file:") return link.href;
  } catch {}
  return null;
}

function makeRecord(record, index, all) {
  const card = build("article", record.type === "formula" ? "record formula-card" : "record");
  card.id = "record-" + record.id;
  const head = build("header", "record-head");
  const actions = build("div", "record-actions");
  if (record.type === "formula") actions.append(button("复制 LaTeX", "record-button", () => copyText(record.latex, "已复制 LaTeX 源码")));
  if (record.type === "reference" && record.url) actions.append(button("复制来源", "record-button", () => copyText(record.url, "已复制来源地址")));
  actions.append(button("编辑", "record-button", () => editRecord(record.type, record)));
  const menu = build("details", "card-menu");
  const summary = build("summary", "", "⋯");
  summary.setAttribute("aria-label", "记录操作");
  const menuItems = build("div", "menu-items");
  const up = button("上移", "", () => moveRecord(record.id, -1));
  const down = button("下移", "", () => moveRecord(record.id, 1));
  up.disabled = index === 0;
  down.disabled = index === all.length - 1;
  menuItems.append(up, down, button("删除", "danger", () => deleteRecord(record)));
  menu.append(summary, menuItems);
  actions.append(menu);
  head.append(build("h2", "", record.title), actions);
  card.append(head);
  if (record.type === "formula") {
    const equation = button("", "math-box math-button", () => editRecord(record.type, record));
    equation.setAttribute("aria-label", "编辑公式 " + record.title);
    equation.title = "点击编辑公式源码";
    showMath(equation, record.latex);
    card.append(equation);
  }
  if (record.type === "reference" && record.url) {
    const href = referenceHref(record.url);
    const link = build(href ? "a" : "span", "ref-link", record.url);
    if (href) {
      link.href = href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    }
    card.append(link);
  }
  if (record.text) card.append(build("p", "record-text", record.text));
  return card;
}

function focusRecord(id) {
  const record = byId("record-" + id);
  if (!record) return;
  byId("records").querySelector(".target")?.classList.remove("target");
  record.classList.add("target");
  record.scrollIntoView({ block: "start", behavior: "smooth" });
}

function render() {
  const { chapter, section } = current();
  renderNavigation();
  byId("breadcrumb").textContent = chapter.title;
  byId("section-title").textContent = section.title;
  byId("section-summary").textContent = section.description || chapter.description || "";
  byId("section-toolbar").hidden = false;
  byId("record-count").textContent = section.blocks.length + " 条";
  byId("records").replaceChildren(...section.blocks.map(makeRecord));
  byId("outline-list").replaceChildren(...section.blocks.map(record =>
    button(record.title, "outline-link", () => focusRecord(record.id))));
  if (!section.blocks.length) {
    byId("records").append(build("div", "empty-state", "这里还没有记录。可以先写一条笔记，或插入一条公式。"));
  }
  const adjacent = byId("nearby");
  const index = chapter.sections.indexOf(section);
  const next = chapter.sections[index + 1];
  adjacent.hidden = !next;
  if (next) adjacent.replaceChildren(build("span", "", "本章下一节"), button(next.title, "outline-link", () => chooseSection(next.id)));
}

function moveRecord(id, step) {
  const blocks = current().section.blocks;
  const from = blocks.findIndex(record => record.id === id);
  const dest = from + step;
  if (from < 0 || dest < 0 || dest >= blocks.length) return;
  [blocks[from], blocks[dest]] = [blocks[dest], blocks[from]];
  render();
  focusRecord(id);
  persist();
}

function deleteRecord(record) {
  if (!confirm("删除「" + record.title + "」？")) return;
  const section = current().section;
  section.blocks = section.blocks.filter(item => item.id !== record.id);
  render();
  persist();
}

function newId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return "item-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);
}

function editRecord(type, record = null) {
  entryEdit = { type, record, section: current().section };
  byId("editor-section").textContent = entryEdit.section.title;
  byId("editor-heading").textContent = (record ? "编辑" : (type === "formula" ? "插入" : "新增")) + typeNames[type];
  byId("entry-title").value = record?.title ?? "";
  byId("entry-text").value = record?.text ?? "";
  byId("entry-latex").value = record?.latex ?? "";
  byId("entry-link").value = record?.url ?? "";
  byId("entry-text-label").textContent = type === "formula" ? "本步说明与适用条件" : "记录内容";
  byId("editor-math").hidden = type !== "formula";
  byId("editor-source").hidden = type !== "reference";
  byId("entry-latex").required = type === "formula";
  if (type === "formula") showMath(byId("entry-preview"), byId("entry-latex").value);
  byId("entry-dialog").showModal();
  (record && type === "formula" ? byId("entry-latex") : byId("entry-title")).focus();
}

function submitRecord(event) {
  event.preventDefault();
  const { type, record, section } = entryEdit;
  const title = byId("entry-title").value.trim();
  if (!title) { byId("entry-title").focus(); return; }
  const value = { id: record?.id ?? newId(), type, title, text: byId("entry-text").value.trim() };
  if (type === "formula") {
    value.latex = cleanLatex(byId("entry-latex").value);
    if (!value.latex) { byId("entry-latex").focus(); return; }
  }
  if (type === "reference") value.url = byId("entry-link").value.trim();
  if (record) section.blocks[section.blocks.indexOf(record)] = value;
  else section.blocks.push(value);
  byId("entry-dialog").close();
  render();
  focusRecord(value.id);
  persist();
}

function editSection(create) {
  const { chapter, section } = current();
  sectionEdit = { chapter, section: create ? null : section };
  byId("section-editor-chapter").textContent = chapter.title;
  byId("section-editor-title").textContent = create ? "新建小节" : "编辑小节";
  byId("section-name").value = sectionEdit.section?.title ?? "";
  byId("section-description").value = sectionEdit.section?.description ?? "";
  byId("section-dialog").showModal();
  byId("section-name").focus();
}

function submitSection(event) {
  event.preventDefault();
  const title = byId("section-name").value.trim();
  if (!title) { byId("section-name").focus(); return; }
  const { chapter, section } = sectionEdit;
  const description = byId("section-description").value.trim();
  const value = section ?? { id: newId(), blocks: [] };
  Object.assign(value, { title, description });
  if (!section) chapter.sections.push(value);
  byId("section-dialog").close();
  chooseSection(value.id);
  persist();
}

function search() {
  const buffer = byId("search-results");
  const terms = byId("query").value.toLowerCase().trim().split(/s+/).filter(Boolean);
  if (!terms.length) {
    buffer.replaceChildren(build("p", "search-hint", "例如 P2、瞬时转向率、公式中的变量名。"));
    return;
  }
  const found = [];
  const includes = s => terms.every(term => s.toLowerCase().includes(term));
  for (const chapter of doc.chapters) {
    for (const section of chapter.sections) {
      if (includes(section.title + " " + chapter.title + " " + section.description)) found.push([chapter, section, null]);
      for (const record of section.blocks) {
        if (includes([record.title, record.text, record.latex, record.url].join(" "))) found.push([chapter, section, record]);
      }
    }
  }
  buffer.replaceChildren(...found.slice(0, 60).map(([chapter, section, record]) => {
    const item = button("", "search-item", () => {
      byId("search-dialog").close();
      chooseSection(section.id, record?.id);
    });
    item.append(build("strong", "", record?.title ?? section.title), build("small", "", record ? chapter.title + " · " + section.title : chapter.title));
    return item;
  }));
  if (!found.length) buffer.append(build("p", "search-hint", "没有匹配的记录。"));
  if (found.length > 60) buffer.append(build("p", "search-hint", "还有 " + (found.length - 60) + " 条，添加关键词缩小范围。"));
}

function openSearch() {
  if (!doc || document.querySelector("dialog[open]")) return;
  byId("query").value = "";
  search();
  byId("search-dialog").showModal();
  byId("query").focus();
}

function writeDownload(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = build("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1);
}

function markdown() {
  const lines = ["# 四轮独立转向 AGV 论文资料", ""];
  for (const chapter of doc.chapters) {
    lines.push("## " + chapter.title, "", chapter.description, "");
    for (const section of chapter.sections) {
      lines.push("### " + section.title, "", section.description, "");
      for (const record of section.blocks) {
        lines.push("#### " + record.title, "");
        if (record.type === "formula") lines.push("$$", record.latex, "$$", "");
        if (record.type === "reference" && record.url) lines.push(record.url, "");
        if (record.text) lines.push(record.text, "");
      }
    }
  }
  return lines.join("\n");
}

async function restore(file) {
  if (!file) return;
  try {
    if (file.size > 15 * 1024 * 1024) throw new Error("备份文件过大");
    const backup = JSON.parse((await file.text()).replace(/^﻿/, ""));
    const next = validate(backup.data ?? backup);
    if (!confirm("用此备份替换当前工作台的记录？")) return;
    doc = next;
    chooseSection(findSection(activeSection) ? activeSection : doc.chapters[0].sections[0].id);
    persist();
    byId("export-dialog").close();
    announce("已导入备份");
  } catch (error) { announce("导入失败 · " + error.message); }
}

function keepPending() {
  return localWrite(".pending", { revision, data: doc });
}

async function flush() {
  if (sending || blocked) return;
  sending = true;
  try {
    while (written < generation) {
      const taking = generation;
      const response = await fetch("/api/workspace", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: doc, revision }),
        signal: AbortSignal.timeout(8000)
      });
      if (response.status === 409) {
        blocked = true;
        status("文件已被其他窗口更新 · 请导出本页草稿", "issue");
        announce("检测到另一份更新。可从「备份与导出」下载本页记录。");
        return;
      }
      if (!response.ok) throw new Error("文件保存失败");
      const result = await response.json();
      revision = result.revision;
      written = taking;
      if (generation !== written) keepPending();
    }
    localWrite(".pending", null);
    status("已保存到本地资料文件", "ok");
  } catch {
    const backed = keepPending();
    status(backed ? "文件暂未写入 · 浏览器草稿已保存" : "文件暂未写入 · 请下载备份", "issue");
  } finally {
    sending = false;
  }
}

function persist() {
  if (usingDisk) {
    generation++;
    const mirror = keepPending();
    if (!blocked) {
      status("正在保存到本地资料文件");
      void flush();
    } else if (!mirror) status("文件版本冲突 · 请下载备份", "issue");
  } else {
    if (fileBase !== JSON.stringify(localRead(".file"))) {
      recovery = doc;
      const backed = localWrite(".file-draft", doc);
      status(backed ? "其他页面已保存 · 本页草稿可导出" : "其他页面已保存 · 请导出本页草稿", "issue");
      return;
    }
    const ok = localWrite(".file", doc);
    if (ok) fileBase = JSON.stringify(doc);
    status(ok ? "已保存在当前浏览器" : "浏览器无法自动保存 · 请下载备份", ok ? "ok" : "issue");
  }
}

function openBackup() {
  if (!doc) return;
  byId("backup-location").textContent = usingDisk
    ? "通过启动器打开时，资料保存到网页同目录的 workspace.json。"
    : "直接打开网页时，记录保存在当前浏览器。用 JSON 备份可迁移到其他浏览器或使用启动器的本地工作台。";
  byId("backup-recovery")?.remove();
  if (recovery) {
    const item = button("下载未合并的浏览器草稿", "backup-action", () =>
      writeDownload("论文工作台-未合并草稿.json", JSON.stringify(recovery, null, 2), "application/json;charset=utf-8"));
    item.id = "backup-recovery";
    byId("restore-json").before(item);
  }
  byId("export-dialog").showModal();
}

async function start() {
  const defaultDoc = validate(window.THESIS_SEED);
  if (["http:", "https:"].includes(location.protocol)) {
    try {
      const response = await fetch("/api/workspace", { cache: "no-store", signal: AbortSignal.timeout(3500) });
      if (!response.ok) throw new Error();
      const result = await response.json();
      doc = validate(result.data);
      revision = result.revision;
      usingDisk = true;
      status("已连接本地资料文件", "ok");
      const pending = localRead(".pending");
      if (pending?.data) {
        if (pending.revision === revision) {
          doc = validate(pending.data);
          generation++;
          void flush();
        } else {
          recovery = validate(pending.data);
          announce("已找到未合并的浏览器草稿，可在「备份与导出」下载。");
        }
      }
    } catch {
      if (!usingDisk) status("本地服务未连接 · 改用浏览器保存", "issue");
    }
  }
  if (!doc) {
    const saved = localRead(".file");
    fileBase = JSON.stringify(saved);
    try { doc = validate(saved); }
    catch { doc = defaultDoc; }
    try { recovery = validate(localRead(".file-draft")); } catch {}
    if (location.protocol === "file:") status("本页记录自动保存到浏览器", "ok");
  }
  if (addBuiltInNotes(doc)) persist();
  const previous = localRead(".selection");
  activeSection = (previous && findSection(previous) ? previous : null)
    ?? (findSection(defaultSection) ? defaultSection : doc.chapters[0].sections[0].id);
  render();
}

byId("search-open").onclick = openSearch;
byId("export-open").onclick = openBackup;
byId("add-formula").onclick = () => editRecord("formula");
byId("add-text").onclick = () => editRecord("text");
byId("add-source").onclick = () => editRecord("reference");
byId("edit-section").onclick = () => editSection(false);
byId("entry-form").onsubmit = submitRecord;
byId("section-form").onsubmit = submitSection;
byId("entry-latex").oninput = () => showMath(byId("entry-preview"), byId("entry-latex").value);
byId("query").oninput = search;
byId("download-markdown").onclick = () => writeDownload("论文资料.md", markdown(), "text/markdown;charset=utf-8");
byId("download-json").onclick = () => writeDownload("论文工作台备份.json", JSON.stringify(doc, null, 2), "application/json;charset=utf-8");
byId("restore-json").onclick = () => byId("restore-file").click();
byId("restore-file").onchange = event => {
  void restore(event.target.files[0]);
  event.target.value = "";
};
for (const close of document.querySelectorAll("[data-close]")) {
  close.onclick = () => close.closest("dialog").close();
}
document.addEventListener("keydown", event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    openSearch();
  }
});
window.addEventListener("storage", event => {
  if (!event.key || event.key !== key + ".file" || usingDisk || event.storageArea !== localStorage || !doc) return;
  status("其他页面更新了浏览器存档 · 刷新可读最新", "issue");
});
void start();
