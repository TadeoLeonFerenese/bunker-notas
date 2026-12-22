import React from 'react';
import { View, Text, Image, StyleSheet, TextStyle } from 'react-native';

export interface MarkdownColors {
  text: string;
  textMuted: string;
  accent: string;
  surface: string;
  codeBg: string;
  border: string;
  fontFamily: string;
}

export interface MarkdownRendererProps {
  content: string;
  placeholder?: string;
  colors: MarkdownColors;
  resolvedImages?: Record<string, string>;
}

/**
 * Limpia la sintaxis Markdown cruda para vistas previas prolijas en tarjetas (NoteCard)
 */
export function stripMarkdownForPreview(md?: string): string {
  if (!md) return '';
  return md
    .replace(/```[\s\S]*?```/g, '[código]')
    .replace(/!\[.*?\]\(.*?\)/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '• ')
    .replace(/^>\s?/gm, '')
    .replace(/\*\*\*(.*?)\*\*\*/g, '$1')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/(^|[^\w*])\*([^\s*][^*]*?[^\s*]|[^\s*])\*(?!\*)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

/**
 * Parsea formato inline (negrita, cursiva, negrita+cursiva, subrayado, tachado, código inline)
 * en nodos <Text> nativos de React Native sin WebView ni lag.
 */
function renderInlineTokens(
  text: string,
  colors: MarkdownColors,
  baseStyle: TextStyle,
  keyPrefix: string
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Orden de prioridad: código inline > *** > ** > __ > ~~ > *cursiva*
  const tokenRegex = /(`[^`\n]+`|\*\*\*[^*\n]+?\*\*\*|\*\*[^*\n]+?\*\*|__[^_\n]+?__|~~[^~\n]+?~~|\*(?!\s)[^*\n]+?(?<!\s)\*)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let tokenIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const token = match[0];
    const key = `${keyPrefix}-t-${tokenIdx++}`;

    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <Text
          key={key}
          style={[
            baseStyle,
            {
              fontFamily: 'SpaceMono_400Regular',
              fontSize: Math.max(13, (baseStyle.fontSize || 16) - 2),
              backgroundColor: colors.codeBg,
              color: colors.accent,
            },
          ]}
        >
          {token.slice(1, -1)}
        </Text>
      );
    } else if (token.startsWith('***') && token.endsWith('***')) {
      nodes.push(
        <Text key={key} style={[baseStyle, styles.boldItalic]}>
          {token.slice(3, -3)}
        </Text>
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      const inner = token.slice(2, -2);
      nodes.push(
        <Text key={key} style={[baseStyle, styles.bold]}>
          {renderInlineTokens(inner, colors, { ...baseStyle, fontWeight: '700' }, key)}
        </Text>
      );
    } else if (token.startsWith('__') && token.endsWith('__')) {
      const inner = token.slice(2, -2);
      nodes.push(
        <Text key={key} style={[baseStyle, styles.underline]}>
          {renderInlineTokens(inner, colors, { ...baseStyle, textDecorationLine: 'underline' }, key)}
        </Text>
      );
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      nodes.push(
        <Text key={key} style={[baseStyle, styles.strikethrough]}>
          {token.slice(2, -2)}
        </Text>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <Text key={key} style={[baseStyle, styles.italic]}>
          {token.slice(1, -1)}
        </Text>
      );
    } else {
      nodes.push(token);
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

const BULLET_CHARS = ['•', '◦', '▪'];

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = React.memo(
  ({ content, placeholder, colors, resolvedImages }) => {
    if (!content || content.trim().length === 0) {
      return (
        <Text
          style={{
            fontFamily: colors.fontFamily,
            fontSize: 16,
            lineHeight: 24,
            color: colors.textMuted,
          }}
        >
          {placeholder || ''}
        </Text>
      );
    }

    const baseTextStyle: TextStyle = {
      fontFamily: colors.fontFamily,
      fontSize: 16,
      lineHeight: 24,
      color: colors.text,
    };

    const lines = content.replace(/\r\n/g, '\n').split('\n');
    const elements: React.ReactNode[] = [];

    let i = 0;
    while (i < lines.length) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();

      // 1. Bloque de código fenced (```)
      if (trimmed.startsWith('```')) {
        const codeLines: string[] = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i]);
          i++;
        }
        // Saltar cierre ```
        if (i < lines.length && lines[i].trim().startsWith('```')) {
          i++;
        }
        elements.push(
          <View
            key={`code-${i}`}
            style={[
              styles.codeBlock,
              {
                backgroundColor: colors.codeBg,
                borderColor: colors.border,
              },
            ]}
          >
            <Text
              style={[
                styles.codeBlockText,
                { color: colors.text },
              ]}
            >
              {codeLines.join('\n')}
            </Text>
          </View>
        );
        continue;
      }

      // 2. Línea vacía (espaciado natural entre párrafos)
      if (trimmed.length === 0) {
        elements.push(<View key={`sp-${i}`} style={styles.emptyLine} />);
        i++;
        continue;
      }

      // 3. Separador horizontal (---, ***, ___)
      if (/^([-*_])\1{2,}$/.test(trimmed)) {
        elements.push(
          <View
            key={`hr-${i}`}
            testID="markdown-hr"
            style={[styles.hr, { backgroundColor: colors.border }]}
          />
        );
        i++;
        continue;
      }

      // 4. Encabezados (#, ##, ###, ####)
      const headingMatch = trimmed.match(/^(#{1,4})\s+(.*)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const headingText = headingMatch[2];
        const fontSize = level === 1 ? 22 : level === 2 ? 19 : level === 3 ? 17 : 16;
        const headingStyle: TextStyle = {
          fontFamily: colors.fontFamily,
          fontSize,
          lineHeight: fontSize + 8,
          fontWeight: '700',
          color: colors.text,
        };
        elements.push(
          <Text key={`h-${i}`} style={[headingStyle, styles.heading]}>
            {renderInlineTokens(headingText, colors, headingStyle, `h-${i}`)}
          </Text>
        );
        i++;
        continue;
      }

      // 5. Imagen Markdown ![alt](uri)
      const imageMatch = trimmed.match(/^!\[(.*?)\]\((.*?)\)$/);
      if (imageMatch) {
        const alt = imageMatch[1];
        const rawUri = imageMatch[2];
        const displayUri = (resolvedImages && resolvedImages[rawUri]) || rawUri;
        if (displayUri && !displayUri.endsWith('.enc')) {
          elements.push(
            <Image
              key={`img-${i}`}
              source={{ uri: displayUri }}
              accessibilityLabel={alt || 'Imagen'}
              style={styles.image}
              resizeMode="contain"
            />
          );
        } else {
          elements.push(
            <View
              key={`img-placeholder-${i}`}
              style={[styles.imagePlaceholder, { backgroundColor: colors.codeBg, borderColor: colors.border }]}
            >
              <Text style={{ fontFamily: colors.fontFamily, color: colors.textMuted, fontSize: 13 }}>
                🖼️ {alt || 'Imagen cifrada'}
              </Text>
            </View>
          );
        }
        i++;
        continue;
      }

      // 6. Citas (> texto)
      const quoteMatch = rawLine.match(/^\s*>\s?(.*)$/);
      if (quoteMatch) {
        const quoteStyle: TextStyle = {
          ...baseTextStyle,
          fontStyle: 'italic',
          color: colors.textMuted,
        };
        elements.push(
          <View
            key={`q-${i}`}
            style={[styles.blockquote, { borderLeftColor: colors.accent }]}
          >
            <Text style={quoteStyle}>
              {renderInlineTokens(quoteMatch[1], colors, quoteStyle, `q-${i}`)}
            </Text>
          </View>
        );
        i++;
        continue;
      }

      // 7. Lista con viñetas (*, -, +, •) con soporte de sub-listas indentadas (formato Gemini)
      const bulletMatch = rawLine.match(/^(\s*)([-*+•])\s+(.*)$/);
      if (bulletMatch) {
        const leadingSpaces = bulletMatch[1].replace(/\t/g, '  ').length;
        const indentLevel = Math.min(2, Math.floor(leadingSpaces / 2));
        const bulletChar = BULLET_CHARS[indentLevel];
        const itemText = bulletMatch[3];
        elements.push(
          <View
            key={`ul-${i}`}
            style={[styles.listRow, { paddingLeft: indentLevel * 18 }]}
          >
            <Text
              style={[
                baseTextStyle,
                styles.bulletMarker,
                { color: colors.accent },
              ]}
            >
              {bulletChar}
            </Text>
            <Text style={[baseTextStyle, styles.listText]}>
              {renderInlineTokens(itemText, colors, baseTextStyle, `ul-${i}`)}
            </Text>
          </View>
        );
        i++;
        continue;
      }

      // 8. Lista numerada (1., 2., ...) con soporte de sub-listas indentadas
      const orderedMatch = rawLine.match(/^(\s*)(\d+)\.\s+(.*)$/);
      if (orderedMatch) {
        const leadingSpaces = orderedMatch[1].replace(/\t/g, '  ').length;
        const indentLevel = Math.min(2, Math.floor(leadingSpaces / 2));
        const numberLabel = `${orderedMatch[2]}.`;
        const itemText = orderedMatch[3];
        elements.push(
          <View
            key={`ol-${i}`}
            style={[styles.listRow, { paddingLeft: indentLevel * 18 }]}
          >
            <Text
              style={[
                baseTextStyle,
                styles.orderedMarker,
                { color: colors.accent },
              ]}
            >
              {numberLabel}
            </Text>
            <Text style={[baseTextStyle, styles.listText]}>
              {renderInlineTokens(itemText, colors, baseTextStyle, `ol-${i}`)}
            </Text>
          </View>
        );
        i++;
        continue;
      }

      // 9. Párrafo normal
      elements.push(
        <Text key={`p-${i}`} style={[baseTextStyle, styles.paragraph]}>
          {renderInlineTokens(rawLine, colors, baseTextStyle, `p-${i}`)}
        </Text>
      );
      i++;
    }

    return <View style={styles.container}>{elements}</View>;
  }
);

const styles = StyleSheet.create({
  container: {
    width: '100%',
  },
  paragraph: {
    marginBottom: 4,
  },
  emptyLine: {
    height: 10,
  },
  heading: {
    marginTop: 8,
    marginBottom: 6,
  },
  bold: {
    fontWeight: '700',
  },
  italic: {
    fontStyle: 'italic',
  },
  boldItalic: {
    fontWeight: '700',
    fontStyle: 'italic',
  },
  underline: {
    textDecorationLine: 'underline',
  },
  strikethrough: {
    textDecorationLine: 'line-through',
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 5,
  },
  bulletMarker: {
    width: 18,
    fontWeight: '700',
    textAlign: 'left',
  },
  orderedMarker: {
    minWidth: 24,
    marginRight: 4,
    fontWeight: '700',
    textAlign: 'left',
  },
  listText: {
    flex: 1,
  },
  blockquote: {
    borderLeftWidth: 3,
    paddingLeft: 12,
    paddingVertical: 2,
    marginVertical: 6,
  },
  hr: {
    height: 1,
    width: '100%',
    marginVertical: 12,
  },
  codeBlock: {
    borderRadius: 10,
    borderWidth: 1,
    padding: 12,
    marginVertical: 8,
  },
  codeBlockText: {
    fontFamily: 'SpaceMono_400Regular',
    fontSize: 13,
    lineHeight: 20,
  },
  image: {
    width: '100%',
    height: 220,
    borderRadius: 10,
    marginVertical: 8,
  },
  imagePlaceholder: {
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    marginVertical: 8,
    alignItems: 'center',
  },
});
