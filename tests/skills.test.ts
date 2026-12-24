import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentClient } from "../src/client";
import { createAgentStore } from "../src/store";
import { canEditSkill, skillFileName, skillToMarkdown } from "../src/types";
import { MockWebSocket, ackConnect } from "./helpers/mock-websocket";

async function connectTo(version: string) {
  const store = createAgentStore();
  const client = new AgentClient(store.getState().actions);
  client.connect("wss://test.com/ws", "w1");
  await new Promise((r) => setTimeout(r, 10));
  const ws = MockWebSocket.instances[0] as MockWebSocket;
  ackConnect(ws, true, undefined, { name: "dooers-agents-server", version });
  return { client, store, ws };
}

function sentOfType(ws: MockWebSocket, type: string) {
  return ws.sent.map((s) => JSON.parse(s)).filter((f) => f.type === type);
}

function skill(id: string, scope: "user" | "workspace" | "agent", extra: Record<string, unknown> = {}) {
  return {
    id,
    agent_id: "w1",
    organization_id: "o1",
    workspace_id: "ws1",
    user_id: scope === "user" ? "u1" : "",
    ...(scope === "agent" ? { organization_id: "", workspace_id: "" } : {}),
    scope,
    name: `Skill ${id}`,
    description: "quando usar",
    body: "1. passo",
    enabled: true,
    author_id: "u1",
    author_name: "Ana",
    use_count: 0,
    created_at: "2026-12-21T10:00:00Z",
    updated_at: "2026-12-21T10:00:00Z",
    ...extra,
  };
}

describe("skills added to the agent", () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.stubGlobal("WebSocket", MockWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is never requested from servers older than 0.43.0", async () => {
    const { client, ws } = await connectTo("0.42.0");
    expect(client.supportsSkills()).toBe(false);
    expect(client.requestSkills()).toBe(false);
    await expect(client.deleteSkill("sk_1")).rejects.toThrow("0.43.0");
    expect(sentOfType(ws, "skill.list")).toEqual([]);
  });

  it("keeps the list in sync and sends create, upload, toggle, share and delete", async () => {
    const { client, store, ws } = await connectTo("0.43.0");
    expect(client.requestSkills()).toBe(true);
    expect(store.getState().skills.isLoading).toBe(true);
    ws.receive({
      id: "r1",
      type: "skill.list.result",
      payload: {
        skills: [skill("sk_w", "workspace"), skill("sk_u", "user")],
        available: true,
        can_manage_workspace: false,
        in_workspace: true,
      },
    });
    const state = store.getState().skills;
    expect(state).toMatchObject({ loaded: true, isLoading: false, available: true, inWorkspace: true });
    expect(state.items.map((s) => s.id)).toEqual(["sk_u", "sk_w"]);

    ws.receive({ id: "u", type: "skill.upsert", payload: { skill: skill("sk_u", "user", { enabled: false }) } });
    expect(store.getState().skills.items[0]?.enabled).toBe(false);
    ws.receive({ id: "d", type: "skill.deleted", payload: { skill_id: "sk_w" } });
    expect(store.getState().skills.items.map((s) => s.id)).toEqual(["sk_u"]);

    void client.createSkill({ name: "A", description: "B", body: "C" });
    void client.uploadSkill("---\nname: x\n---", { filename: "x.md" });
    void client.updateSkill("sk_u", { enabled: true });
    void client.shareSkill("sk_u");
    void client.deleteSkill("sk_u");
    expect(sentOfType(ws, "skill.create").map((f) => f.payload)).toEqual([
      { name: "A", description: "B", body: "C", scope: "user" },
      { markdown: "---\nname: x\n---", filename: "x.md", scope: "user" },
    ]);
    expect(sentOfType(ws, "skill.update").map((f) => f.payload)).toEqual([
      { skill_id: "sk_u", enabled: true },
      { skill_id: "sk_u", scope: "workspace" },
    ]);
    expect(sentOfType(ws, "skill.delete")[0].payload).toEqual({ skill_id: "sk_u" });
  });

  it("downloads as a .md the server reads back, and applies the editing rule", () => {
    const md = skillToMarkdown({ name: 'Análise "ABC"', description: "Curva ABC", body: "1. passo\n" });
    expect(md).toBe('---\nname: "Análise \\"ABC\\""\ndescription: "Curva ABC"\n---\n\n1. passo\n');
    expect(skillFileName({ name: "Relatório de Vendas / Semanal" })).toBe("relatorio-de-vendas-semanal.md");
    const team = { scope: "workspace", authorId: "u1" } as never;
    expect(canEditSkill(team, { userId: "u2", canManageWorkspace: false })).toBe(false);
    expect(canEditSkill(team, { userId: "u1", canManageWorkspace: false })).toBe(true);
    expect(canEditSkill(team, { userId: "u2", canManageWorkspace: true })).toBe(true);
    const agentWide = { scope: "agent", authorId: "u1" } as never;
    expect(canEditSkill(agentWide, { userId: "u1", canManageWorkspace: true })).toBe(false);
    expect(canEditSkill(agentWide, { userId: "u2", canManageWorkspace: false, canManageAgent: true })).toBe(true);
  });

  it("lists agent-wide skills first for configurators and promotes a personal one to the agent", async () => {
    const { client, store, ws } = await connectTo("0.44.0");
    expect(client.requestSkills()).toBe(true);
    ws.receive({
      id: "r1",
      type: "skill.list.result",
      payload: {
        skills: [skill("sk_w", "workspace"), skill("sk_u", "user"), skill("sk_a", "agent")],
        available: true,
        can_manage_workspace: true,
        can_manage_agent: true,
        in_workspace: true,
      },
    });
    const state = store.getState().skills;
    expect(state.canManageAgent).toBe(true);
    expect(state.items.map((s) => s.id)).toEqual(["sk_a", "sk_u", "sk_w"]);
    void client.createSkill({ name: "Tom", description: "sempre", body: "cordial", scope: "agent" });
    void client.shareSkill("sk_u", "agent");
    expect(sentOfType(ws, "skill.create")[0].payload.scope).toBe("agent");
    expect(sentOfType(ws, "skill.update")[0].payload).toEqual({ skill_id: "sk_u", scope: "agent" });
  });
});

describe("skill folders (agents-server ≥ 0.45.0)", () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.stubGlobal("WebSocket", MockWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function answer(ws: MockWebSocket, type: string, results: (frame: { id: string; payload: Record<string, unknown> }) => Record<string, unknown>[]) {
    const frames = sentOfType(ws, type);
    const frame = frames[frames.length - 1];
    for (const data of results(frame)) {
      ws.receive({ id: `r-${Math.random()}`, type: "skill.result", payload: { ack_id: frame.id, data } });
    }
    ws.receive({ id: `a-${Math.random()}`, type: "ack", payload: { ack_id: frame.id, ok: true } });
  }

  async function tick() {
    await new Promise((r) => setTimeout(r, 0));
  }

  it("is refused before 0.45.0 and reads storage info from the list", async () => {
    const old = await connectTo("0.44.0");
    expect(old.client.supportsSkillFiles()).toBe(false);
    await expect(old.client.listSkillFiles("sk_1")).rejects.toThrow("0.45.0");

    MockWebSocket.instances = [];
    const { client, store, ws } = await connectTo("0.45.0");
    client.requestSkills();
    ws.receive({
      id: "r1",
      type: "skill.list.result",
      payload: {
        skills: [skill("sk_1", "user", { slug: "pdf-forms", version: 3, file_count: 2, total_bytes: 900, secrets: ["GH_TOKEN"] })],
        available: true,
        files_enabled: true,
        storage_used_bytes: 900,
        storage_limit_bytes: 2147483648,
      },
    });
    const state = store.getState().skills;
    expect(state).toMatchObject({ filesEnabled: true, storageUsedBytes: 900, storageLimitBytes: 2147483648 });
    expect(state.items[0]).toMatchObject({ slug: "pdf-forms", version: 3, fileCount: 2, secrets: ["GH_TOKEN"] });
  });

  it("uploads in pieces, then imports", async () => {
    const { client, ws } = await connectTo("0.45.0");
    const bytes = new Uint8Array(600 * 1024).fill(7);
    const progress: number[] = [];
    const done = client.uploadSkillFile(bytes, { filename: "pdf.zip", onProgress: (f) => progress.push(f) });
    await tick();
    answer(ws, "skill.upload.chunk", () => []);
    await tick();
    answer(ws, "skill.upload.chunk", () => []);
    await tick();
    answer(ws, "skill.import", () => [{ skill: skill("sk_9", "user", { slug: "pdf" }), created: true }]);
    const result = await done;
    const chunks = sentOfType(ws, "skill.upload.chunk");
    expect(chunks.map((c) => c.payload.index)).toEqual([0, 1]);
    expect(new Set(chunks.map((c) => c.payload.upload_id)).size).toBe(1);
    expect(atob(chunks[0].payload.data).length).toBe(512 * 1024);
    expect(sentOfType(ws, "skill.import")[0].payload).toMatchObject({ filename: "pdf.zip", scope: "user" });
    expect(progress).toEqual([0.5, 1]);
    expect(result).toMatchObject({ created: true, skill: { id: "sk_9", slug: "pdf" } });
  });

  it("joins export pieces in order and maps versions, files and secrets", async () => {
    const { client, ws } = await connectTo("0.45.0");
    const exported = client.exportSkill("sk_1");
    await tick();
    answer(ws, "skill.export", () => [
      { filename: "pdf-forms.zip", mime: "application/zip", index: 1, total: 2, data: btoa("CD") },
      { filename: "pdf-forms.zip", mime: "application/zip", index: 0, total: 2, data: btoa("AB") },
    ]);
    const file = await exported;
    expect(file.filename).toBe("pdf-forms.zip");
    expect(new TextDecoder().decode(file.data)).toBe("ABCD");

    const versions = client.listSkillVersions("sk_1");
    await tick();
    answer(ws, "skill.versions", () => [
      { skill_id: "sk_1", active: 2, versions: [{ number: 2, created_at: "t", note: "edited", file_count: 1, total_bytes: 5 }] },
    ]);
    expect(await versions).toEqual({
      active: 2,
      versions: [{ number: 2, createdAt: "t", createdBy: null, authorName: "", note: "edited", fileCount: 1, totalBytes: 5 }],
    });

    const read = client.readSkillFile("sk_1", "scripts/x.py");
    await tick();
    answer(ws, "skill.file", () => [{ path: "scripts/x.py", mime: "text/x-python", size: 8, data: btoa("print(1)") }]);
    expect(new TextDecoder().decode((await read).data)).toBe("print(1)");

    const grant = client.grantSkillSecret("sk_1", "GH_TOKEN");
    await tick();
    answer(ws, "skill.secret.grant", () => [{ skill_id: "sk_1", declared: ["GH_TOKEN"], granted: ["GH_TOKEN"] }]);
    expect(await grant).toEqual({ declared: ["GH_TOKEN"], granted: ["GH_TOKEN"] });
  });

  it("rejects with the server's message", async () => {
    const { client, ws } = await connectTo("0.45.0");
    const restore = client.restoreSkillVersion("sk_1", 9);
    await tick();
    const frame = sentOfType(ws, "skill.restore")[0];
    ws.receive({ id: "a", type: "ack", payload: { ack_id: frame.id, ok: false, error: { code: "INVALID_PAYLOAD", message: "version 9 does not exist" } } });
    await expect(restore).rejects.toThrow("version 9 does not exist");
  });
});
