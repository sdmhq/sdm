import { test } from "node:test";
import assert from "node:assert/strict";
import { apiRequest, ApiError, UsageError } from "../src/lib/http.js";
import { installMockFetch } from "../test-support/mock-fetch.js";

const auth = { apiKey: "sdm_live_test0000000000000000000000000000000000", baseUrl: "http://localhost:3400" };

test("apiRequest sends Authorization: Bearer <key> and parses JSON", async () => {
  const mock = installMockFetch(({ method, pathname, headers }) => {
    assert.equal(method, "GET");
    assert.equal(pathname, "/api/v1/packs");
    assert.equal(headers.Authorization, `Bearer ${auth.apiKey}`);
    return { status: 200, body: { packs: [], total: 0 } };
  });
  try {
    const res = await apiRequest("GET", "/api/v1/packs", { auth });
    assert.deepEqual(res, { packs: [], total: 0 });
  } finally {
    mock.restore();
  }
});

test("apiRequest sends query params and JSON body", async () => {
  const mock = installMockFetch(({ searchParams, body }) => {
    assert.equal(searchParams.get("limit"), "5");
    assert.deepEqual(body, { source: { type: "text", text: "hi" } });
    return { status: 202, body: { id: "pack_1", status: "created", statusUrl: "/api/v1/packs/pack_1" } };
  });
  try {
    const res = await apiRequest("POST", "/api/v1/packs", {
      auth,
      query: { limit: 5 },
      body: { source: { type: "text", text: "hi" } },
    });
    assert.equal(res.id, "pack_1");
  } finally {
    mock.restore();
  }
});

test("apiRequest throws ApiError with the server's error message on non-2xx", async () => {
  const mock = installMockFetch(() => ({ status: 404, body: { error: "item not found" } }));
  try {
    await assert.rejects(
      () => apiRequest("GET", "/api/v1/items/x/metrics", { auth }),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 404);
        assert.equal(err.message, "item not found");
        return true;
      },
    );
  } finally {
    mock.restore();
  }
});

test("apiRequest throws UsageError before calling fetch when apiKey is missing", async () => {
  let fetchCalled = false;
  const mock = installMockFetch(() => {
    fetchCalled = true;
    return { status: 200, body: {} };
  });
  try {
    await assert.rejects(
      () => apiRequest("GET", "/api/v1/packs", { auth: { apiKey: "", baseUrl: "http://localhost:3400" } }),
      UsageError,
    );
    assert.equal(fetchCalled, false);
  } finally {
    mock.restore();
  }
});

test("apiRequest refuses plain http:// to a non-loopback host and never calls fetch", async () => {
  let fetchCalled = false;
  const mock = installMockFetch(() => {
    fetchCalled = true;
    return { status: 200, body: {} };
  });
  try {
    await assert.rejects(
      () => apiRequest("GET", "/api/v1/packs", { auth: { apiKey: auth.apiKey, baseUrl: "http://example.com" } }),
      UsageError,
    );
    assert.equal(fetchCalled, false, "a cleartext request to a non-loopback host must never be sent");
  } finally {
    mock.restore();
  }
});

test("apiRequest allows plain http:// to a non-loopback host when auth.insecure is set", async () => {
  const mock = installMockFetch(({ pathname }) => {
    assert.equal(pathname, "/api/v1/packs");
    return { status: 200, body: { packs: [], total: 0 } };
  });
  try {
    const res = await apiRequest("GET", "/api/v1/packs", {
      auth: { apiKey: auth.apiKey, baseUrl: "http://example.com", insecure: true },
    });
    assert.deepEqual(res, { packs: [], total: 0 });
  } finally {
    mock.restore();
  }
});

test("apiRequest allows plain http:// to loopback hosts without --insecure", async () => {
  for (const host of ["http://localhost:3400", "http://127.0.0.1:3400", "http://[::1]:3400", "http://foo.localhost:3400"]) {
    const mock = installMockFetch(() => ({ status: 200, body: { packs: [], total: 0 } }));
    try {
      const res = await apiRequest("GET", "/api/v1/packs", { auth: { apiKey: auth.apiKey, baseUrl: host } });
      assert.deepEqual(res, { packs: [], total: 0 }, `expected ${host} to be treated as loopback`);
    } finally {
      mock.restore();
    }
  }
});

test("apiRequest allows https:// to any host without --insecure", async () => {
  const mock = installMockFetch(() => ({ status: 200, body: { packs: [], total: 0 } }));
  try {
    const res = await apiRequest("GET", "/api/v1/packs", {
      auth: { apiKey: auth.apiKey, baseUrl: "https://app.socialdigitalmarketer.com" },
    });
    assert.deepEqual(res, { packs: [], total: 0 });
  } finally {
    mock.restore();
  }
});
