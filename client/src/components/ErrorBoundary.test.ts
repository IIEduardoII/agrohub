import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ErrorBoundary from "./ErrorBoundary";

describe("ErrorBoundary", () => {
  it("shows a localized recovery message without rendering exception details", () => {
    const state = ErrorBoundary.getDerivedStateFromError(
      new Error("private implementation detail at /srv/agrohub/server.ts:42")
    );
    const boundary = new ErrorBoundary({ children: null });
    boundary.state = state;

    const markup = renderToStaticMarkup(boundary.render());

    expect(markup).toContain('role="alert"');
    expect(markup).toContain("Ocorreu um erro inesperado.");
    expect(markup).toContain("Recarregar página");
    expect(markup).not.toContain("private implementation detail");
    expect(markup).not.toContain("/srv/agrohub/server.ts");
  });
});
