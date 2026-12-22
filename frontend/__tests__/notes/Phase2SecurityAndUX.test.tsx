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
jest.mock('expo-av', () => ({
  Audio: {
    Recording: jest.fn().mockImplementation(() => ({
      prepareToRecordAsync: jest.fn().mockResolvedValue({}),
      startAsync: jest.fn().mockResolvedValue({}),
      stopAndUnloadAsync: jest.fn().mockResolvedValue({}),
      getURI: jest.fn().mockReturnValue('file:///mock/cache/rec.m4a'),
    })),
    Sound: {
      createAsync: jest.fn().mockResolvedValue({
        sound: {
          playAsync: jest.fn(),
          pauseAsync: jest.fn(),
          stopAsync: jest.fn(),
          unloadAsync: jest.fn(),
          setOnPlaybackStatusUpdate: jest.fn(),
        },
        status: { isLoaded: true, durationMillis: 1000 },
      }),
    },
    setAudioModeAsync: jest.fn().mockResolvedValue({}),
    requestPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  },
}));
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn().mockResolvedValue({ canceled: true }),
}));
jest.mock('expo-linking', () => ({
  parse: jest.fn(() => ({ hostname: '', path: '', queryParams: {} })),
  useURL: jest.fn(() => null),
  addEventListener: jest.fn(() => ({ remove: jest.fn() })),
}));
jest.mock('expo-share-intent', () => ({
  useShareIntent: () => ({
    hasShareIntent: false,
    shareIntent: { text: '', webUrl: '', files: [] },
    resetShareIntent: jest.fn(),
  }),
  ShareIntentProvider: ({ children }: any) => children,
}));

import React from 'react';
import { AppState, Platform } from 'react-native';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';
import * as Notifications from 'expo-notifications';
import { AppContent, AUTO_LOCK_TIMEOUT_MS } from '../../App';
import { ThemeProvider } from '../../src/theme/ThemeContext';
import { database } from '../../src/database';
import NoteModel from '../../src/database/Note';
import * as EncryptionModule from '../../src/notes/encryption';

const LocalAuthentication = require('expo-local-authentication');

describe('Fase 2 — Zero-Knowledge, Background Auto-Lock, Buscador Seguro y Notificaciones', () => {
  const SESSION_KEY = 'test-session-key-32chars-long-value!';
  const SECRET_TOKEN = 'ghp_SUPER_SECRETO_FASE2';
  let appStateListeners: Array<(state: string) => void> = [];
  let notificationListener: ((response: any) => void) | null = null;
  let addEventListenerSpy: jest.SpyInstance;

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.useFakeTimers();

    appStateListeners = [];
    notificationListener = null;

    addEventListenerSpy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_type: any, handler: any) => {
      appStateListeners.push(handler);
      return { remove: jest.fn() } as any;
    });

    (Notifications.addNotificationResponseReceivedListener as jest.Mock).mockImplementation((cb: any) => {
      notificationListener = cb;
      return { remove: jest.fn() };
    });

    EncryptionModule.encryption.setSessionKey(SESSION_KEY);
    await EncryptionModule.storeSecureCredential('app_pin_hash', await EncryptionModule.hashPin('123456', 'test-salt'));
    await EncryptionModule.storeSecureCredential('app_encryption_salt', 'test-salt');
    await EncryptionModule.storeSecureCredential('app_derived_key', SESSION_KEY);
    await EncryptionModule.storeSecureCredential('app_user_pin', '123456');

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
    addEventListenerSpy.mockRestore();
    jest.useRealTimers();
  });

  async function createNote(title: string, content: string, isSecure: boolean): Promise<NoteModel> {
    const storedContent = isSecure ? EncryptionModule.encryption.encrypt(content) : content;
    let created!: NoteModel;
    await database.write(async () => {
      created = await database.collections.get<NoteModel>('notes').create((n: any) => {
        n.title = title;
        n.content = storedContent;
        n.isSecure = isSecure;
        n.isMarked = false;
        n.audioUri = '';
        n.color = 'default';
        n.illustration = 'none';
      });
    });
    return created;
  }

  async function renderAuthenticated(notes: NoteModel[]) {
    LocalAuthentication.getEnrolledLevelAsync.mockResolvedValue(3);
    LocalAuthentication.hasHardwareAsync.mockResolvedValue(true);
    LocalAuthentication.isEnrolledAsync.mockResolvedValue(true);
    LocalAuthentication.authenticateAsync.mockResolvedValueOnce({ success: true });

    const utils = render(
      <ThemeProvider>
        <AppContent notes={notes} />
      </ThemeProvider>
    );

    await act(async () => {
      jest.advanceTimersByTime(100);
    });

    await waitFor(() => {
      expect(utils.getByTestId('search-notes-input')).toBeTruthy();
    });

    return utils;
  }

  it('1. El buscador NO debe matchear notas seguras contra su ciphertext Base64 (ej. "U2Fsd")', async () => {
    const secureNote = await createNote('Claves Banco', SECRET_TOKEN, true);
    // Verificar que el ciphertext real empieza con U2Fsd (formato OpenSSL de CryptoJS)
    expect(secureNote.content.startsWith('U2Fsd')).toBe(true);

    const { getByTestId, queryByText } = await renderAuthenticated([secureNote]);

    fireEvent.changeText(getByTestId('search-notes-input'), 'U2Fsd');

    await waitFor(() => {
      expect(queryByText('Claves Banco')).toBeNull();
    });

    // Pero buscar por su título sí debe encontrarla
    fireEvent.changeText(getByTestId('search-notes-input'), 'Banco');
    await waitFor(() => {
      expect(queryByText('Claves Banco')).toBeTruthy();
    });
  });

  it('2. Tocar una notificación de recordatorio para una nota creada DESPUÉS del montaje debe abrirla (sin stale closure)', async () => {
    const { rerender, getByText, getAllByText } = await renderAuthenticated([]);

    // Crear nota nueva DESPUÉS del montaje inicial
    const laterNote = await createNote('Recordatorio Tardío', 'Revisar servidor prod', false);

    rerender(
      <ThemeProvider>
        <AppContent notes={[laterNote]} />
      </ThemeProvider>
    );

    await waitFor(() => expect(getByText('Recordatorio Tardío')).toBeTruthy());

    // Simular toque en la notificación nativa
    expect(notificationListener).not.toBeNull();
    await act(async () => {
      notificationListener!({
        notification: {
          request: {
            content: {
              data: { noteId: laterNote.id },
            },
          },
        },
      });
    });

    await waitFor(() => {
      expect(getByText('Modo lectura • Tocá para editar')).toBeTruthy();
      expect(getAllByText('Revisar servidor prod').length).toBeGreaterThanOrEqual(2);
    });
  });

  it('3. Pasar la app a background debe hacer flush inmediato del autosave pendiente antes del debounce de 1s', async () => {
    const note = await createNote('Nota Importante', 'Contenido inicial', false);
    const { getByText, getByPlaceholderText } = await renderAuthenticated([note]);

    fireEvent.press(getByText('Nota Importante'));
    await waitFor(() => expect(getByText('Editar')).toBeTruthy());

    fireEvent.press(getByText('Editar'));
    await waitFor(() => expect(getByPlaceholderText('Título')).toBeTruthy());

    fireEvent.changeText(getByPlaceholderText('Título'), 'Nota Guardada Antes de Background');

    // SIN avanzar 1000ms de debounce, mandamos la app a background
    await act(async () => {
      for (const listener of appStateListeners) {
        listener('background');
      }
      await Promise.resolve();
    });

    const persisted = await database.get<NoteModel>('notes').find(note.id);
    expect(persisted.title).toBe('Nota Guardada Antes de Background');
  });

  it('4. Volver de background tras superar AUTO_LOCK_TIMEOUT_MS debe limpiar sessionKey y bloquear la bóveda', async () => {
    const note = await createNote('Nota Segura', SECRET_TOKEN, true);
    const clearSpy = jest.spyOn(EncryptionModule.encryption, 'clearSessionKey');

    const { getByText, queryByTestId } = await renderAuthenticated([note]);

    const now = Date.now();
    const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(now);

    // Ir a background
    await act(async () => {
      for (const listener of appStateListeners) {
        listener('background');
      }
    });

    // Avanzar más allá del timeout de auto-bloqueo y volver a active
    dateSpy.mockReturnValue(now + AUTO_LOCK_TIMEOUT_MS + 5000);

    await act(async () => {
      for (const listener of appStateListeners) {
        listener('active');
      }
    });

    await waitFor(() => {
      expect(clearSpy).toHaveBeenCalled();
      expect(queryByTestId('search-notes-input')).toBeNull();
    });

    dateSpy.mockRestore();
    clearSpy.mockRestore();
  });

  it('5. En modo lectura renderiza Markdown copiado de Gemini (listas y negritas) y en modo edición delega scroll al ScrollView padre (scrollEnabled=false en nativo)', async () => {
    const geminiNote = await createNote(
      'Receta Gemini',
      '## Ingredientes\n* **Harina:** 500g\n1. Mezclar bien',
      false
    );
    const { getByText, queryByText, getByTestId, getByPlaceholderText } = await renderAuthenticated([geminiNote]);

    // Abrir la nota (entra en Modo Lectura)
    fireEvent.press(getByText('Receta Gemini'));
    await waitFor(() => expect(getByText('Modo lectura • Tocá para editar')).toBeTruthy());

    // Modo Lectura debe renderizar Markdown real de Gemini sin asteriscos crudos
    expect(getByText('Ingredientes')).toBeTruthy();
    expect(getByText('Harina:')).toBeTruthy();
    expect(getByText('•')).toBeTruthy();
    expect(getByText('1.')).toBeTruthy();
    expect(queryByText(/\* \*\*Harina:\*\*/)).toBeNull();

    // Pasar a Modo Edición
    fireEvent.press(getByText('Editar'));
    await waitFor(() => expect(getByTestId('editor-edit-scrollview')).toBeTruthy());

    // En nativo, el TextInput de contenido DEBE tener scrollEnabled={false} para que el ScrollView padre maneje el scroll suave
    const contentInput = getByPlaceholderText('Nota');
    expect(contentInput.props.scrollEnabled).toBe(false);
  });
});
