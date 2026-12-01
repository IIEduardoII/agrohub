import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AssistantPhotoControls,
  PHOTO_ANALYSIS_UNAVAILABLE,
} from "./AssistantPhotoControls";

describe("AssistantPhotoControls", () => {
  it("offers accessible attach and camera inputs when visual AI is enabled", () => {
    const html = renderToStaticMarkup(
      createElement(AssistantPhotoControls, {
        enabled: true,
        onSelectImage: vi.fn(),
      })
    );

    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html.match(/type="file"/g)).toHaveLength(2);
    expect(html).not.toContain(" disabled");
    expect(html).toContain('aria-label="Anexar imagem à conversa"');
    expect(html).toContain('aria-label="Tirar foto para a conversa"');
    expect(html).toContain(
      'aria-label="Selecionar imagem para anexar à conversa"'
    );
    expect(html).toContain(
      'aria-label="Capturar imagem para anexar à conversa"'
    );
    expect(html).toContain('capture="environment"');
    expect(html).toContain("ela só será enviada com a mensagem");
  });

  it("disables image actions with an accessible zero-cost reason when visual AI is unavailable", () => {
    const html = renderToStaticMarkup(
      createElement(AssistantPhotoControls, {
        enabled: false,
        onSelectImage: vi.fn(),
      })
    );

    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html.match(/ disabled/g)).toHaveLength(4);
    expect(html).toContain(PHOTO_ANALYSIS_UNAVAILABLE);
    expect(html).toContain("R$ 0,00");
    expect(html).toContain('aria-describedby="assistant-photo-unavailable"');
  });

  it("disables both image actions while a request is in progress", () => {
    const html = renderToStaticMarkup(
      createElement(AssistantPhotoControls, {
        enabled: true,
        busy: true,
        onSelectImage: vi.fn(),
      })
    );

    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html.match(/ disabled/g)).toHaveLength(4);
    expect(html).toContain("Aguarde a análise atual terminar.");
    expect(html).not.toContain("R$ 0,00");
  });
});
