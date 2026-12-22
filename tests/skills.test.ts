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

function skill(id: string, scope: "user" | "workspace", extra: Record<string, unknown> = {}) {
  return {
    id,
    agent_id: "w1",
    organization_id: "o1",
    workspace_id: "ws1",
    user_id: scope === "user" ? "u1" : "",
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
  });
});
