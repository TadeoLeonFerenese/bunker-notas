import React from 'react';
import { render } from '@testing-library/react-native';
import { MarkdownRenderer, stripMarkdownForPreview } from '../../src/notes/MarkdownRenderer';

const mockColors = {
  text: '#1A202C',
  textMuted: '#718096',
  accent: '#E94560',
  surface: '#FFFFFF',
  codeBg: '#EDF2F7',
  border: '#E2E8F0',
  fontFamily: 'Inter_400Regular',
};

describe('MarkdownRenderer — Formato nativo estilo Gemini / Markdown', () => {
  it('renderiza encabezados (#, ##, ###) sin mostrar los símbolos # crudos', () => {
    const md = '# Título Principal\n## Subtítulo\n### Sección';
    const { getByText, queryByText } = render(
      <MarkdownRenderer content={md} colors={mockColors} />
    );

    expect(getByText('Título Principal')).toBeTruthy();
    expect(getByText('Subtítulo')).toBeTruthy();
    expect(getByText('Sección')).toBeTruthy();
    expect(queryByText('# Título Principal')).toBeNull();
    expect(queryByText('## Subtítulo')).toBeNull();
  });

  it('renderiza negritas (**texto**), negritas con espacios (** texto **), cursivas (*texto*) y subrayado (__texto__)', () => {
    const md = 'Esto tiene **negrita fuerte**, ** con espacios **, *cursiva suave* y __subrayado__.';
    const { getByText, queryByText } = render(
      <MarkdownRenderer content={md} colors={mockColors} />
    );

    expect(getByText('negrita fuerte')).toBeTruthy();
    expect(getByText(' con espacios ')).toBeTruthy();
    expect(getByText('cursiva suave')).toBeTruthy();
    expect(getByText('subrayado')).toBeTruthy();
    expect(queryByText(/\*\*negrita fuerte\*\*/)).toBeNull();
    expect(queryByText(/\*\* con espacios \*\*/)).toBeNull();
    expect(queryByText(/\*cursiva suave\*/)).toBeNull();
  });

  it('renderiza listas típicas copiadas de Gemini (* item, - item, sub-listas y numeradas 1.)', () => {
    const geminiOutput = [
      '## Plan de acción',
      '* **Paso clave:** Revisar credenciales',
      '  * Sub-elemento indentado',
      '- Segundo punto con guion',
      '1. Primero hacer backup',
      '2. Segundo desplegar',
    ].join('\n');

    const { getByText, queryByText, getAllByText } = render(
      <MarkdownRenderer content={geminiOutput} colors={mockColors} />
    );

    expect(getByText('Plan de acción')).toBeTruthy();
    expect(getByText('Paso clave:')).toBeTruthy();
    expect(getByText(/Revisar credenciales/)).toBeTruthy();
    expect(getByText('Sub-elemento indentado')).toBeTruthy();
    expect(getByText('Segundo punto con guion')).toBeTruthy();
    expect(getByText('1.')).toBeTruthy();
    expect(getByText('Primero hacer backup')).toBeTruthy();
    expect(getByText('2.')).toBeTruthy();
    expect(getByText('Segundo desplegar')).toBeTruthy();

    // No deben quedar asteriscos ni marcadores crudos
    expect(queryByText(/\* \*\*Paso clave/)).toBeNull();
    // Deben renderizarse viñetas visuales reales
    expect(getAllByText('•').length).toBeGreaterThanOrEqual(2);
    expect(getAllByText('◦').length).toBeGreaterThanOrEqual(1);
  });

  it('renderiza código inline (`cmd`) y bloques de código (```)', () => {
    const md = 'Ejecutá `npm test` para verificar.\n```ts\nconst x = 42;\n```';
    const { getByText, queryByText } = render(
      <MarkdownRenderer content={md} colors={mockColors} />
    );

    expect(getByText('npm test')).toBeTruthy();
    expect(getByText('const x = 42;')).toBeTruthy();
    expect(queryByText('```ts')).toBeNull();
  });

  it('renderiza citas (> texto) y separadores (---)', () => {
    const md = '> Recordatorio importante\n---';
    const { getByText, getByTestId } = render(
      <MarkdownRenderer content={md} colors={mockColors} />
    );

    expect(getByText('Recordatorio importante')).toBeTruthy();
    expect(getByTestId('markdown-hr')).toBeTruthy();
  });

  it('muestra placeholder cuando el contenido está vacío', () => {
    const { getByText } = render(
      <MarkdownRenderer
        content=""
        placeholder="Toca aquí para escribir..."
        colors={mockColors}
      />
    );

    expect(getByText('Toca aquí para escribir...')).toBeTruthy();
  });

  it('stripMarkdownForPreview limpia asteriscos/hashes y convierte viñetas para NoteCard', () => {
    const raw = '## Lista\n* **Leche** descremada\n- Pan integral';
    const preview = stripMarkdownForPreview(raw);
    expect(preview).not.toContain('**');
    expect(preview).not.toContain('##');
    expect(preview).toContain('• Leche descremada');
    expect(preview).toContain('• Pan integral');
  });
});
