# Epic Technical Specification: Ingestão de Transcrições

Date: 2025-12-01
Author: Wesley
Epic ID: 2
Status: Draft

---

## Overview

O fluxo recebe transcrições por upload e processa conversas elegíveis com IA.
Este epic transforma o backend implementado no Epic 1 em uma experiência funcional de ingestão de dados.

## Objectives and Scope

### In Scope

- ✅ Upload de arquivos .txt e .json via drag-and-drop
- ✅ Validação de formato e tamanho (máx 10MB)
- ✅ Processamento assíncrono com indicador de progresso
- ✅ Metadados e categorização de conversas
- ✅ Integração com AI processing do Epic 1

### Out of Scope

- ❌ Visualização de conversas (Epic 3)
- ❌ Gestão de oportunidades (Epic 4)
- ❌ Cross-conversation intelligence (Epic 5)

## System Architecture Alignment

| Componente | Decisão Arquitetural | ADR |
|------------|---------------------|-----|
| File Upload | react-dropzone | Decision Summary |
| Processing | Inline with streaming | ADR-005 |

**Estrutura de arquivos a criar:**

```
components/
└── upload/
    ├── DropZone.tsx
    ├── FilePreview.tsx
    └── UploadProgress.tsx

app/api/
└── conversations/
    └── upload/
        └── route.ts        # Multipart upload handler
```

## Detailed Design

### Story 2.1: Upload de Arquivos

**Componentes:**
- `DropZone.tsx` - Área de drag-and-drop com react-dropzone
- `FilePreview.tsx` - Preview do arquivo selecionado
- `UploadProgress.tsx` - Barra de progresso

**API Route:**
```typescript
// app/api/conversations/upload/route.ts
POST /api/conversations/upload
Content-Type: multipart/form-data

Body: FormData {
  file: File,        // .txt or .json, max 10MB
  title?: string,
  type?: ConversationType
}

Response 201: { data: Conversation }
Response 400: { error: string } // invalid file
Response 413: { error: string } // file too large
```

### Story 2.2: Processamento de Transcrição

**Flow:**
1. Upload completo → Status: `pendente`
2. Iniciar processamento → Status: `processando`
3. AI extrai insights → Status: `processado`
4. Erro → Status: `erro`

**Progress Stages:**
- "Enviando arquivo..." (0-25%)
- "Analisando conteúdo..." (25-50%)
- "Extraindo insights..." (50-90%)
- "Finalizando..." (90-100%)

### Story 2.5: Metadados e Tipo de Conversa

**Metadata Form Fields:**
- `title` - Editable, auto-suggested by AI
- `type` - Select: reuniao, treinamento, informal, outro
- `tags` - Combobox with autocomplete
- `date` - Date picker
- `duration` - Optional text field

## Dependencies and Integrations

### Dependencies to Add

```json
{
  "dependencies": {
    "react-dropzone": "^14.3.5"
  }
}
```

## Acceptance Criteria Summary

### Story 2.1: Upload de Arquivos
- AC-2.1.1: Área de drag-and-drop funciona
- AC-2.1.2: Aceita apenas .txt e .json
- AC-2.1.3: Limite de 10MB com erro claro
- AC-2.1.4: Barra de progresso visível
- AC-2.1.5: Conversa criada no banco após upload

### Story 2.2: Processamento de Transcrição
- AC-2.2.1: Indicador de progresso com etapas
- AC-2.2.2: Processamento < 2 min para 1h conversa
- AC-2.2.3: Resumo, tópicos, participantes extraídos
- AC-2.2.4: Oportunidades detectadas e salvas
- AC-2.2.5: Conversa aparece na lista após processamento

### Story 2.5: Metadados e Tipo de Conversa
- AC-2.5.1: Formulário de metadados funciona
- AC-2.5.2: Tipos de conversa disponíveis
- AC-2.5.3: Tags com autocomplete
- AC-2.5.4: AI sugere título e tipo
- AC-2.5.5: Metadados salvos corretamente

## Learnings from Epic 1

**From Story 1.1:**
- Database schema ready with all tables
- Type exports: `Conversation`, `NewConversation`, `Opportunity`

**From Story 1.2:**
- Zod validation pattern in `lib/validators/`
- API route pattern with error handling
- `lib/db/index.ts` uses fallback for build

**From Story 1.3:**
- AI processing available via `processTranscription()`
- Structured output schema in `lib/ai/prompts/`
- Retry with exponential backoff implemented

## Test Strategy

### Manual Testing
- Upload various file types and sizes
- Verify processing completes correctly

### Edge Cases
- Empty files
- Very large files (>10MB)
- Invalid JSON format
- Network interruption during upload

---

*Tech spec gerado para Epic 2 - Ingestão de Transcrições*
