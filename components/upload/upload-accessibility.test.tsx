import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DropZone } from "@/components/upload/DropZone";
import { UploadProgress } from "@/components/upload/UploadProgress";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => vi.unstubAllGlobals());

it("oferece um único botão nativo para abrir o seletor de arquivos", () => {
  const html = renderToStaticMarkup(<DropZone onFileSelect={() => {}} />);
  expect(html).toMatch(/<input[^>]*hidden=""/);
  expect(html).not.toContain('tabindex="0"');
  expect(html.match(/<button/g)).toHaveLength(1);
  expect(html).toMatch(/<button.*Arraste um arquivo.*\.txt.*\.json.*<\/button>/);
});

it("expõe o valor do progresso e distingue erro de atualização de estado", () => {
  const sending = renderToStaticMarkup(<UploadProgress status="uploading" progress={25} />);
  expect(sending).toContain('role="progressbar"');
  expect(sending).toContain('aria-valuenow="25"');
  expect(sending).toContain('role="status"');
  const error = renderToStaticMarkup(<UploadProgress status="error" progress={50} error="Falha de envio" />);
  expect(error).toMatch(/role="alert".*Falha de envio/);
});
