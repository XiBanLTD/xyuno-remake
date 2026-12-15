import { test, expect } from "bun:test";
import { moderatedInference } from "../../src/runtime/inference-moderation.js";
import { ModelAdmission } from "../../src/business/inference/model-admission.js";
const admission = new ModelAdmission(async () => ({
  tenant_id: "t",
  models: [
    {
      id: "m",
      version: 1,
      guardrail_policy_ref: "p",
      provider_id: "p",
      upstream_model: "m",
      permissions: [],
    },
  ],
}));
const account = { id: "a", tenant_id: "t" };
const options = {
  requestId: "r",
  configuration: "c",
  signal: new AbortController().signal,
};
test("managed inference fails closed before model invocation without trusted peer", async () => {
  let calls = 0;
  const source = {
    budget: async () => ({ budget: 1 }),
    cancel: async () => {},
    generate: async () => {
      calls++;
      return { text: "safe" };
    },
  } as any;
  await expect(
    moderatedInference(source, admission).generate(
      account,
      { model: "m", messages: [{ role: "user", content: "hello" }] },
      options,
    ),
  ).rejects.toThrow();
  expect(calls).toBe(0);
});
test("input and output checked with correlated identity; blocked output never returned", async () => {
  const bodies: any[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const body = await req.json();
      bodies.push(body);
      return Response.json({
        code: "ok",
        data: {
          operation_id: body.operation_id,
          direction: body.direction,
          allowed: body.direction === "input",
        },
      });
    },
  });
  try {
    let calls = 0;
    const source = {
      budget: async () => ({ budget: 1 }),
      cancel: async () => {},
      generate: async () => {
        calls++;
        return { text: "synthetic output", usage: { tokens: 3 } };
      },
    } as any;
    const executor = moderatedInference(source, admission, {
      origin: server.url.toString(),
      token: "x".repeat(32),
    });
    await expect(
      executor.generate(
        account,
        { model: "m", messages: [{ role: "user", content: "hello" }] },
        options,
      ),
    ).rejects.toThrow();
    expect(calls).toBe(1);
    expect(bodies.map((b) => b.direction)).toEqual(["input", "output"]);
    expect(bodies[0].tenant_id).toBe("t");
    expect(bodies[0].policy_ref).toBe("p");
  } finally {
    server.stop(true);
  }
});
test("checked text callbacks release only after full output passes; replay does not generate", async () => {
  let phase = "input",
    calls = 0;
  const exposed: unknown[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const body = await req.json();
      phase = body.direction;
      return Response.json({
        code: "ok",
        data: {
          allowed: true,
          operation_id: body.operation_id,
          direction: body.direction,
        },
      });
    },
  });
  try {
    const source = {
      budget: async () => ({ budget: 1 }),
      cancel: async () => {},
      generate: async (_a: any, _r: any, o: any) => {
        calls++;
        await o.onEvent?.({ type: "response.text.delta", delta: "safe" });
        expect(exposed.length).toBe(0);
        return { text: "safe" };
      },
    } as any;
    const executor = moderatedInference(source, admission, {
      origin: server.url.toString(),
      token: "x".repeat(32),
    });
    const request = {
      model: "m",
      messages: [{ role: "system", content: "synthetic context" }],
    };
    expect(
      (
        await executor.generate(account, request, {
          ...options,
          onEvent: async (event) => {
            expect(phase).toBe("output");
            exposed.push(event);
          },
        })
      ).text,
    ).toBe("safe");
    expect(exposed.length).toBe(1);
    await executor.review!(account, request, options, { text: "safe" });
    expect(calls).toBe(1);
  } finally {
    server.stop(true);
  }
});
test("tenant mismatch, unsupported multimodal and overlong input never reach supplier", async () => {
  let calls = 0,
    checks = 0;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async () => {
      checks++;
      return Response.json({});
    },
  });
  try {
    const source = {
      budget: async () => ({ budget: 1 }),
      cancel: async () => {},
      generate: async () => {
        calls++;
        return { text: "safe" };
      },
    } as any;
    const executor = moderatedInference(source, admission, {
      origin: server.url.toString(),
      token: "x".repeat(32),
    });
    for (const [who, req] of [
      [{ ...account, tenant_id: "other" }, { model: "m" }],
      [account, { model: "m", audio: { output: true } }],
      [
        account,
        { model: "m", messages: [{ role: "user", content: "x".repeat(2001) }] },
      ],
    ] as any[]) {
      await expect(executor.generate(who, req, options)).rejects.toThrow();
    }
    expect(calls).toBe(0);
    expect(checks).toBe(0);
  } finally {
    server.stop(true);
  }
});

test("latest user and historical context have separate attribution and operation identities", async () => {
  const inputs: any[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const body = await req.json();
      inputs.push(body);
      return Response.json({
        code: "ok",
        data: {
          allowed: true,
          operation_id: body.operation_id,
          direction: body.direction,
        },
      });
    },
  });
  try {
    const source = {
      budget: async () => ({ budget: 1 }),
      cancel: async () => {},
      generate: async () => ({ text: "safe" }),
    } as any;
    await moderatedInference(source, admission, {
      origin: server.url.toString(),
      token: "x".repeat(32),
    }).generate(
      account,
      {
        model: "m",
        messages: [
          { role: "system", content: "system" },
          { role: "user", content: "old user" },
          { role: "assistant", content: "old answer" },
          { role: "user", content: "new user" },
        ],
      },
      options,
    );
    expect(inputs[0].text).toBe("new user");
    expect(inputs[0].input_attribution).toBe("current_user");
    expect(inputs[1].text).toBe("system\nold user\nold answer");
    expect(inputs[1].input_attribution).toBe("mixed_context");
    expect(inputs[0].operation_id).not.toBe(inputs[1].operation_id);
  } finally {
    server.stop(true);
  }
});
