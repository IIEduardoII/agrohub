import { afterEach, describe, expect, it, vi } from "vitest";

describe("public AgroHub service status", () => {
  afterEach(() => {
    vi.doUnmock("./agrohub-auth");
    vi.resetModules();
  });

  it("does not expose internal database errors to unauthenticated callers", async () => {
    const internalError = new Error("SQLITE_CANTOPEN: /srv/agrohub/data/private.sqlite");
    vi.doMock("./agrohub-auth", async importOriginal => {
      const actual = await importOriginal<typeof import("./agrohub-auth")>();
      return {
        ...actual,
        accountCount: vi.fn().mockRejectedValue(internalError),
        emailVerificationReady: vi.fn().mockReturnValue(false),
      };
    });

    const { appRouter } = await import("./routers");
    const caller = appRouter.createCaller({ req: {} as never, res: {} as never, user: null, agroUser: null });

    await expect(caller.agroAuth.status()).resolves.toEqual({
      ready: false,
      ownerExists: true,
      emailReady: false,
      message: "Banco indisponível.",
    });
  });
});
