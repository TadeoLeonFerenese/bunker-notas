// Mocks antes de importar App.tsx
jest.mock('@expo-google-fonts/inter', () => ({
  useFonts: () => [true],
  Inter_400Regular: {},
  Inter_600SemiBold: {},
}));
jest.mock('@expo-google-fonts/roboto', () => ({
  Roboto_400Regular: {},
  Roboto_700Bold: {},
}));
jest.mock('@expo-google-fonts/space-mono', () => ({
  SpaceMono_400Regular: {},
}));
jest.mock('expo-font', () => ({
  loadAsync: () => Promise.resolve(),
  isLoaded: () => true,
}));

const mockSoundCreateAsync = jest.fn();
jest.mock('expo-av', () => ({
  Audio: {
    Recording: jest.fn().mockImplementation(() => ({
      prepareToRecordAsync: jest.fn().mockResolvedValue({}),
      startAsync: jest.fn().mockResolvedValue({}),
      stopAndUnloadAsync: jest.fn().mockResolvedValue({}),
      getURI: jest.fn().mockReturnValue('file:///mock/cache/rec.m4a'),
    })),
    Sound: {
      createAsync: (...args: any[]) => mockSoundCreateAsync(...args),
    },
    setAudioModeAsync: jest.fn().mockResolvedValue({}),
    requestPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  },
}));

jest.mock('react-native-render-html', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return {
    __esModule: true,
    default: (props: any) => React.createElement(Text, null, props.source?.html || ''),
  };
});
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn().mockResolvedValue({ canceled: true }),
}));
jest.mock('expo-linking', () => ({
  parse: jest.fn(() => ({ hostname: '', path: '', queryParams: {} })),
  useURL: jest.fn(() => null),
  addEventListener: jest.fn(() => ({ remove: jest.fn() })),
}));

let mockShareIntentState = {
  hasShareIntent: false,
  shareIntent: { text: '', webUrl: '', files: [] as any[] },
  resetShareIntent: jest.fn(),
};
jest.mock('expo-share-intent', () => ({
  useShareIntent: () => mockShareIntentState,
  ShareIntentProvider: ({ children }: any) => children,
}));

import React from 'react';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';
import { AppContent } from '../../App';
import { ThemeProvider } from '../../src/theme/ThemeContext';
import { database } from '../../src/database';
import NoteModel from '../../src/database/Note';
import * as EncryptionModule from '../../src/notes/encryption';

const LocalAuthentication = require('expo-local-authentication');

describe('Fase 1 — Auditoría de Integridad y Prevención de Data Loss en Notas Privadas', () => {
  const SESSION_KEY = 'test-session-key-32chars-long-value!';
  const SECRET_TOKEN = 'ghp_1234567890_TOKEN_ULTRA_SECRETO_NO_BORRAR';

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.useFakeTimers();

    mockShareIntentState = {
      hasShareIntent: false,
      shareIntent: { text: '', webUrl: '', files: [] },
      resetShareIntent: jest.fn(),
    };

    mockSoundCreateAsync.mockResolvedValue({
      sound: {
        playAsync: jest.fn().mockResolvedValue(undefined),
        pauseAsync: jest.fn().mockResolvedValue(undefined),
        stopAsync: jest.fn().mockResolvedValue(undefined),
        unloadAsync: jest.fn().mockResolvedValue(undefined),
        setOnPlaybackStatusUpdate: jest.fn(),
      },
      status: { isLoaded: true, durationMillis: 5000 },
    });

    // Configurar credenciales válidas en memoria/test store
    EncryptionModule.encryption.setSessionKey(SESSION_KEY);
    await EncryptionModule.storeSecureCredential('app_pin_hash', await EncryptionModule.hashPin('123456', 'test-salt'));
    await EncryptionModule.storeSecureCredential('app_encryption_salt', 'test-salt');
    await EncryptionModule.storeSecureCredential('app_derived_key', SESSION_KEY);
    await EncryptionModule.storeSecureCredential('app_user_pin', '123456');

    // Limpiar DB entre tests
    const existing = await database.collections.get<NoteModel>('notes').query().fetch();
    if (existing.length > 0) {
      await database.write(async () => {
        for (const n of existing) {
          await n.destroyPermanently();
        }
      });
    }
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function createRealSecureNote(title: string, plaintextContent: string, audioUri = ''): Promise<NoteModel> {
    const encryptedContent = EncryptionModule.encryption.encrypt(plaintextContent);
    let created!: NoteModel;
    await database.write(async () => {
      created = await database.collections.get<NoteModel>('notes').create((n: any) => {
        n.title = title;
        n.content = encryptedContent;
        n.isSecure = true;
        n.isMarked = false;
        n.audioUri = audioUri;
        n.color = 'default';
        n.illustration = 'none';
      });
    });
    return created;
  }

  async function loginAndOpenSecureNote(note: NoteModel) {
    LocalAuthentication.getEnrolledLevelAsync.mockResolvedValue(3);
    LocalAuthentication.hasHardwareAsync.mockResolvedValue(true);
    LocalAuthentication.isEnrolledAsync.mockResolvedValue(true);
    LocalAuthentication.authenticateAsync.mockResolvedValueOnce({ success: true }); // Login

    const utils = render(
      <ThemeProvider>
        <AppContent notes={[note]} />
      </ThemeProvider>
    );

    await act(async () => {
      jest.advanceTimersByTime(100);
    });

    await waitFor(() => {
      expect(utils.getByText(note.title)).toBeTruthy();
    });

    LocalAuthentication.authenticateAsync.mockResolvedValueOnce({ success: true }); // Open note
    fireEvent.press(utils.getByText(note.title));

    await act(async () => {
      jest.advanceTimersByTime(350);
    });

    await waitFor(() => {
      expect(utils.getByText('Modo lectura • Tocá para editar')).toBeTruthy();
    });

    return utils;
  }

  it('1. Al cambiar SOLO el título de una nota privada (biometría), el token interno DEBE quedar 100% intacto en SQLite sin re-escribir content', async () => {
    const note = await createRealSecureNote('Token GitHub', SECRET_TOKEN);
    const originalCiphertext = note.content;
    const { getByText, getAllByText, getByPlaceholderText } = await loginAndOpenSecureNote(note);

    // Verificar que el token se muestra desencriptado en modo lectura
    expect(getByText(SECRET_TOKEN)).toBeTruthy();

    // Tocar el título dentro del modal abierto (último nodo en árbol) para entrar a modo edición
    const titleMatches = getAllByText('Token GitHub');
    fireEvent.press(titleMatches[titleMatches.length - 1]);

    await waitFor(() => {
      expect(getByPlaceholderText('Título')).toBeTruthy();
    });

    // Cambiar SOLO el título
    fireEvent.changeText(getByPlaceholderText('Título'), 'Token GitHub Producción');

    // Presionar "Listo" y luego avanzar timers (autosave)
    fireEvent.press(getByText('Listo'));

    await act(async () => {
      jest.advanceTimersByTime(1500);
    });

    // Verificar directamente en WatermelonDB: el título cambió y el ciphertext de content NO fue tocado ni borrado
    const persisted = await database.get<NoteModel>('notes').find(note.id);
    expect(persisted.title).toBe('Token GitHub Producción');
    expect(persisted.isSecure).toBe(true);
    expect(persisted.content).toBe(originalCiphertext);
    expect(EncryptionModule.encryption.decrypt(persisted.content)).toBe(SECRET_TOKEN);
  });

  it('2. Abrir una nota privada en modo lectura y cerrarla sin editar NO debe escribir ni re-encriptar en SQLite', async () => {
    const note = await createRealSecureNote('Nota Solo Lectura', SECRET_TOKEN);
    const originalCiphertext = note.content;
    const writeSpy = jest.spyOn(database, 'write');

    const { getByTestId } = await loginAndOpenSecureNote(note);

    // Esperar más de 1 segundo (debounce del autosave viejo) sin editar nada
    await act(async () => {
      jest.advanceTimersByTime(2500);
    });

    // Cerrar el editor con botón back
    fireEvent.press(getByTestId('editor-back-button'));

    await act(async () => {
      jest.advanceTimersByTime(500);
    });

    // NO debe haberse llamado database.write ni cambiado el ciphertext
    expect(writeSpy).not.toHaveBeenCalled();
    const persisted = await database.get<NoteModel>('notes').find(note.id);
    expect(persisted.content).toBe(originalCiphertext);

    writeSpy.mockRestore();
  });

  it('3. Presionar "Listo" y luego "Volver" rápidamente NO debe provocar race conditions ni pérdida del token', async () => {
    const note = await createRealSecureNote('Token AWS', SECRET_TOKEN);
    const { getByText, getByPlaceholderText, getByTestId } = await loginAndOpenSecureNote(note);

    fireEvent.press(getByText('Editar'));
    await waitFor(() => expect(getByPlaceholderText('Título')).toBeTruthy());

    fireEvent.changeText(getByPlaceholderText('Título'), 'Token AWS Nuevo');

    // Disparo rápido consecutivo: Listo + Volver sin esperar el debounce
    fireEvent.press(getByText('Listo'));
    fireEvent.press(getByTestId('editor-back-button'));

    await act(async () => {
      jest.advanceTimersByTime(2000);
    });

    const persisted = await database.get<NoteModel>('notes').find(note.id);
    expect(persisted.title).toBe('Token AWS Nuevo');
    expect(persisted.isSecure).toBe(true);
    expect(EncryptionModule.encryption.decrypt(persisted.content)).toBe(SECRET_TOKEN);
  });

  it('4. Cancelar el modal de PIN debe cancelar el timer biométrico pendiente (sin prompt fantasma)', async () => {
    const note = await createRealSecureNote('Nota Biométrica', SECRET_TOKEN);

    LocalAuthentication.getEnrolledLevelAsync.mockResolvedValue(3);
    LocalAuthentication.hasHardwareAsync.mockResolvedValue(true);
    LocalAuthentication.isEnrolledAsync.mockResolvedValue(true);
    LocalAuthentication.authenticateAsync.mockResolvedValueOnce({ success: true }); // Login

    const { getByText } = render(
      <ThemeProvider>
        <AppContent notes={[note]} />
      </ThemeProvider>
    );

    await act(async () => {
      jest.advanceTimersByTime(100);
    });

    await waitFor(() => expect(getByText('Nota Biométrica')).toBeTruthy());

    // Limpiar contador de llamadas después del login
    LocalAuthentication.authenticateAsync.mockClear();

    // Tocar la nota segura → abre PIN modal con timer de 300ms
    fireEvent.press(getByText('Nota Biométrica'));

    await waitFor(() => expect(getByText('Cancelar')).toBeTruthy());

    // Cancelar ANTES de los 300ms
    fireEvent.press(getByText('Cancelar'));

    await act(async () => {
      jest.advanceTimersByTime(600);
    });

    // La biometría NO debe haberse disparado tras cancelar
    expect(LocalAuthentication.authenticateAsync).not.toHaveBeenCalled();
  });

  it('5. Recibir un Share Intent mientras una nota privada está abierta NO debe sobrescribir la nota privada ni quitarle isSecure', async () => {
    const note = await createRealSecureNote('Token Privado', SECRET_TOKEN);
    const { rerender } = await loginAndOpenSecureNote(note);

    // Simular llegada de Share Intent externo mientras la nota privada está abierta
    mockShareIntentState = {
      hasShareIntent: true,
      shareIntent: { text: 'Texto compartido desde WhatsApp', webUrl: '', files: [] },
      resetShareIntent: jest.fn(),
    };

    rerender(
      <ThemeProvider>
        <AppContent notes={[note]} />
      </ThemeProvider>
    );

    await act(async () => {
      jest.advanceTimersByTime(2000);
    });

    // La nota privada original DEBE permanecer 100% intacta y cifrada
    const persisted = await database.get<NoteModel>('notes').find(note.id);
    expect(persisted.title).toBe('Token Privado');
    expect(persisted.isSecure).toBe(true);
    expect(EncryptionModule.encryption.decrypt(persisted.content)).toBe(SECRET_TOKEN);
  });

  it('6. Reproducir audio de una nota segura debe pasar la URI desencriptada (no .enc) y abrirla sin editar NO debe re-encriptar ni duplicar el archivo', async () => {
    const decryptFileSpy = jest
      .spyOn(EncryptionModule, 'decryptFile')
      .mockResolvedValue('file:///mock/cache/temp_decrypted.m4a');
    const encryptFileSpy = jest
      .spyOn(EncryptionModule, 'encryptFile')
      .mockResolvedValue('file:///mock/documents/audio_new.m4a.enc');

    const note = await createRealSecureNote(
      'Nota Voz Secreta',
      SECRET_TOKEN,
      'file:///mock/documents/audio_original.m4a.enc'
    );

    const { getByText } = await loginAndOpenSecureNote(note);

    // Avanzar timers sin editar → NO debe re-encriptar el audio
    await act(async () => {
      jest.advanceTimersByTime(2500);
    });

    expect(encryptFileSpy).not.toHaveBeenCalled();

    // Tocar reproducir → debe crear Audio.Sound con la URI desencriptada, jamás con .enc
    mockSoundCreateAsync.mockClear();
    fireEvent.press(getByText('▶ Reproducir'));

    await waitFor(() => {
      expect(mockSoundCreateAsync).toHaveBeenCalled();
    });

    const firstCallArg = mockSoundCreateAsync.mock.calls[0][0];
    expect(firstCallArg.uri).not.toMatch(/\.enc$/);
    expect(firstCallArg.uri).toBe('file:///mock/cache/temp_decrypted.m4a');

    decryptFileSpy.mockRestore();
    encryptFileSpy.mockRestore();
  });
});
