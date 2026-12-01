import React, { useRef } from "react";
import { Camera, ImagePlus } from "lucide-react";

export const PHOTO_ANALYSIS_UNAVAILABLE = "Análise por foto indisponível";

type AssistantPhotoControlsProps = {
  enabled: boolean;
  disabledReason?: string;
  busy?: boolean;
  onSelectImage: (file: File) => void;
};

export function AssistantPhotoControls({
  enabled,
  disabledReason = `${PHOTO_ANALYSIS_UNAVAILABLE}. A IA visual está pausada para manter o custo do projeto em R$ 0,00.`,
  busy = false,
  onSelectImage,
}: AssistantPhotoControlsProps) {
  const attachmentInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const disabled = !enabled || busy;

  const selectFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file) onSelectImage(file);
  };

  return (
    <div
      className="assistant-photo-controls"
      aria-describedby={!enabled ? "assistant-photo-unavailable" : undefined}
    >
      <input
        ref={attachmentInput}
        className="sr-only"
        type="file"
        accept="image/*"
        aria-label="Selecionar imagem para anexar à conversa"
        disabled={disabled}
        onChange={selectFile}
      />
      <button
        className="button secondary small"
        type="button"
        aria-label="Anexar imagem à conversa"
        title={
          !enabled
            ? disabledReason
            : busy
              ? "Aguarde a análise atual terminar."
              : "Escolher uma imagem; ela só será enviada com a mensagem"
        }
        disabled={disabled}
        onClick={() => attachmentInput.current?.click()}
      >
        <ImagePlus size={15} aria-hidden="true" />
      </button>
      <input
        ref={cameraInput}
        className="sr-only"
        type="file"
        accept="image/*"
        capture="environment"
        aria-label="Capturar imagem para anexar à conversa"
        disabled={disabled}
        onChange={selectFile}
      />
      <button
        className="button secondary small"
        type="button"
        aria-label="Tirar foto para a conversa"
        title={
          !enabled
            ? disabledReason
            : busy
              ? "Aguarde a análise atual terminar."
              : "Tirar uma foto; ela só será enviada com a mensagem"
        }
        disabled={disabled}
        onClick={() => cameraInput.current?.click()}
      >
        <Camera size={15} aria-hidden="true" />
      </button>
      {!enabled && (
        <span id="assistant-photo-unavailable" className="sr-only">
          {disabledReason}
        </span>
      )}
    </div>
  );
}
