import { backupService, BackupData } from '../../src/backup/BackupService';
import { database } from '../../src/database';

jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///mock-cache/',
  documentDirectory: 'file:///mock-documents/',
  writeAsStringAsync: jest.fn().mockResolvedValue(undefined),
  readAsStringAsync: jest.fn().mockResolvedValue(JSON.stringify({
    app: 'Bunker Notas',
    version: '1.0.0',
    exportedAt: '2026-05-26T12:00:00.000Z',
    notes: [
      {
        title: 'Nota pública',
        content: 'Contenido visible',
        isSecure: false,
        isMarked: true,
        createdAt: 1710000000000,
        updatedAt: 1710000000000,
      },
      {
        title: 'Nota secreta',
        content: 'iv:salt:encrypted-content',
        isSecure: true,
        isMarked: false,
        color: 'red',
        illustration: 'lock',
        createdAt: 1710000000000,
        updatedAt: 1710000000000,
      },
    ],
  })),
  EncodingType: { UTF8: 'utf8' },
  getInfoAsync: jest.fn(),
}));

jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn().mockResolvedValue(true),
  shareAsync: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn().mockResolvedValue({
    canceled: false,
    assets: [{ uri: 'file:///mock-import.bunker' }],
  }),
}));

describe('BackupService - MVP Punto 4: Portabilidad', () => {
  beforeEach(async () => {
    await database.write(async () => {
      await database.collections.get('notes').create((n: any) => {
        n.title = 'Test note';
        n.content = 'Test content';
        n.isSecure = false;
        n.isMarked = false;
      });
    });
  });

  afterEach(async () => {
    const all = await database.collections.get('notes').query().fetch();
    await database.write(async () => {
      for (const n of all) {
        await n.destroyPermanently();
      }
    });
  });

  it('should export notes and return a file path', async () => {
    const path = await backupService.exportNotes();
    expect(path).toMatch(/\.bunker$/);
    expect(path).toContain('file:///mock-cache/');
  });

  it('should share the exported file', async () => {
    const path = await backupService.exportNotes();
    await expect(backupService.shareBackup(path)).resolves.not.toThrow();
  });

  it('should throw if sharing is not available', async () => {
    const mockSharing = require('expo-sharing');
    mockSharing.isAvailableAsync.mockResolvedValueOnce(false);

    await expect(backupService.shareBackup('/fake/path.bunker')).rejects.toThrow(
      'Compartir archivos no está disponible en este dispositivo'
    );
  });

  it('should pick and import notes from a file and preserve dates', async () => {
    const count = await backupService.pickAndImport();
    expect(count).toBe(2);

    const all = await database.collections.get('notes').query().fetch();
    const imported = all.find(n => (n as any).title === 'Nota pública') as any;
    expect(imported).toBeDefined();
    expect(new Date(imported.createdAt).getTime()).toBe(1710000000000);
    expect(new Date(imported.updatedAt).getTime()).toBe(1710000000000);
  });

  it('should return 0 if document picker is canceled', async () => {
    const mockPicker = require('expo-document-picker');
    mockPicker.getDocumentAsync.mockResolvedValueOnce({ canceled: true, assets: [] });

    const count = await backupService.pickAndImport();
    expect(count).toBe(0);
  });

  it('should throw error for invalid backup file', async () => {
    const mockFS = require('expo-file-system/legacy');
    mockFS.readAsStringAsync.mockResolvedValueOnce(JSON.stringify({ foo: 'bar' }));

    await expect(backupService.pickAndImport()).rejects.toThrow(
      'El archivo no es un respaldo válido de Bunker Notas'
    );
  });

  it('should import secure notes with ciphertext preserved', async () => {
    const mockFS = require('expo-file-system/legacy');
    mockFS.readAsStringAsync.mockResolvedValueOnce(JSON.stringify({
      app: 'Bunker Notas',
      version: '1.0.0',
      exportedAt: '2026-05-26T12:00:00.000Z',
      notes: [
        {
          title: 'Secure',
          content: 'iv:salt:encrypted-value',
          isSecure: true,
          isMarked: false,
          createdAt: 1710000000000,
          updatedAt: 1710000000000,
        },
      ],
    }));

    await backupService.pickAndImport();

    const all = await database.collections.get('notes').query().fetch();
    const secure = all.find(n => (n as any).isSecure) as any;
    expect(secure).toBeDefined();
    expect(secure.title).toBe('Secure');
    expect(secure.content).toBe('iv:salt:encrypted-value');
  });

  it('should export encrypted Zero-Knowledge envelope without leaking plaintext titles or content', async () => {
    const mockFS = require('expo-file-system/legacy');
    let writtenContent = '';
    mockFS.writeAsStringAsync.mockImplementation(async (_: string, content: string) => {
      writtenContent = content;
    });

    await backupService.exportNotes();

    // Ningún dato en texto plano debe aparecer en el archivo .bunker exportado
    expect(writtenContent).not.toContain('Test note');
    expect(writtenContent).not.toContain('Test content');

    const envelope = JSON.parse(writtenContent);
    expect(envelope.app).toBe('Bunker Notas');
    expect(envelope.format).toBe('bunker-encrypted-v2');
    expect(typeof envelope.encryptedPayload).toBe('string');
    expect(envelope.encryptedPayload.length).toBeGreaterThan(20);
  });

  it('should round-trip export and import encrypted v2 .bunker files and deduplicate on re-import', async () => {
    const mockFS = require('expo-file-system/legacy');
    let exportedFileContent = '';
    mockFS.writeAsStringAsync.mockImplementation(async (_: string, content: string) => {
      exportedFileContent = content;
    });

    await backupService.exportNotes();

    // Borrar la DB local y restaurar desde el archivo cifrado v2
    const allBefore = await database.collections.get('notes').query().fetch();
    await database.write(async () => {
      for (const n of allBefore) {
        await n.destroyPermanently();
      }
    });

    mockFS.readAsStringAsync.mockResolvedValueOnce(exportedFileContent);
    const firstImportCount = await backupService.pickAndImport();
    expect(firstImportCount).toBe(1);

    // Re-importar el mismo archivo NO debe duplicar notas existentes
    mockFS.readAsStringAsync.mockResolvedValueOnce(exportedFileContent);
    const secondImportCount = await backupService.pickAndImport();
    expect(secondImportCount).toBe(0);

    const allAfter = await database.collections.get('notes').query().fetch();
    expect(allAfter.length).toBe(1);
    expect((allAfter[0] as any).title).toBe('Test note');
  });
});
