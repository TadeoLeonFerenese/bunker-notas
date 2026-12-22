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

const mockSoundInstance = {
  playAsync: jest.fn().mockResolvedValue(undefined),
  replayAsync: jest.fn().mockResolvedValue(undefined),
  setPositionAsync: jest.fn().mockResolvedValue(undefined),
  pauseAsync: jest.fn().mockResolvedValue(undefined),
  stopAsync: jest.fn().mockResolvedValue(undefined),
  unloadAsync: jest.fn().mockResolvedValue(undefined),
  setOnPlaybackStatusUpdate: jest.fn(),
};
const mockSoundCreateAsync = jest.fn();

jest.mock('expo-av', () => ({
  Audio: {
    Recording: jest.fn().mockImplementation(() => ({
      prepareToRecordAsync: jest.fn().mockResolvedValue({}),
      startAsync: jest.fn().mockResolvedValue({}),
      stopAndUnloadAsync: jest.fn().mockResolvedValue({}),
      getURI: jest.fn().mockReturnValue('file:///mock/cache/rec_1.m4a'),
    })),
    Sound: {
      createAsync: (...args: any[]) => mockSoundCreateAsync(...args),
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
import { Alert } from 'react-native';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImagePicker from 'expo-image-picker';
import { AppContent } from '../../App';
import { ThemeProvider } from '../../src/theme/ThemeContext';
import { database } from '../../src/database';
import NoteModel from '../../src/database/Note';
import * as EncryptionModule from '../../src/notes/encryption';

const LocalAuthentication = require('expo-local-authentication');

describe('Auditoría de Audios, Fotos, IA y Limpieza en Disco', () => {
  const SESSION_KEY = 'test-session-key-32chars-long-value!';
  let statusCallback: ((status: any) => void) | null = null;

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    statusCallback = null;

    mockSoundInstance.setOnPlaybackStatusUpdate.mockImplementation((cb: any) => {
      statusCallback = cb;
    });

    mockSoundCreateAsync.mockResolvedValue({
      sound: mockSoundInstance,
      status: { isLoaded: true, durationMillis: 4000 },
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
    jest.useRealTimers();
  });

  async function createNote(title: string, content: string, audioUri = ''): Promise<NoteModel> {
    let created!: NoteModel;
    await database.write(async () => {
      created = await database.collections.get<NoteModel>('notes').create((n: any) => {
        n.title = title;
        n.content = content;
        n.isSecure = false;
        n.isMarked = false;
        n.audioUri = audioUri;
        n.color = 'default';
        n.illustration = 'none';
      });
    });
    return created;
  }

  async function renderAuth(notes: NoteModel[]) {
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

    await waitFor(() => expect(utils.getByTestId('search-notes-input')).toBeTruthy());
    return utils;
  }

  it('1. Al terminar un audio (didJustFinish), volver a presionar Reproducir DEBE reiniciar desde 0 (replayAsync / setPositionAsync(0))', async () => {
    const note = await createNote('Nota Audio', 'Hola', 'file:///mock/documents/audio_1.m4a');
    const { getByText } = await renderAuth([note]);

    fireEvent.press(getByText('Nota Audio'));
    await waitFor(() => expect(getByText('▶ Reproducir')).toBeTruthy());

    // Primera reproducción
    fireEvent.press(getByText('▶ Reproducir'));
    await waitFor(() => expect(mockSoundCreateAsync).toHaveBeenCalled());

    // Simular fin de reproducción
    await act(async () => {
      statusCallback?.({ isLoaded: true, positionMillis: 4000, durationMillis: 4000, didJustFinish: true });
    });

    await waitFor(() => expect(getByText('▶ Reproducir')).toBeTruthy());

    // Segunda reproducción tras finalizar → debe reiniciar desde 0
    fireEvent.press(getByText('▶ Reproducir'));

    await waitFor(() => {
      const restarted =
        mockSoundInstance.replayAsync.mock.calls.length > 0 ||
        mockSoundInstance.setPositionAsync.mock.calls.some((c: any[]) => c[0] === 0);
      expect(restarted).toBe(true);
    });
  });

  it('2. Al eliminar una nota con audio e imágenes locales, DEBE limpiar también los archivos en disco', async () => {
    const deleteAsyncMock = FileSystem.deleteAsync as jest.Mock;
    const note = await createNote(
      'Nota Con Media',
      'Texto\n![Imagen](file:///mock/documents/image_99.jpg)\n',
      'file:///mock/documents/audio_99.m4a'
    );

    const alertSpy = jest.spyOn(Alert, 'alert');
    const { getByText } = await renderAuth([note]);

    fireEvent(getByText('Nota Con Media'), 'onLongPress');
    const deleteBtn = (alertSpy.mock.calls[0][2] as any)?.find((b: any) => b.text === 'Eliminar');

    await act(async () => {
      await deleteBtn?.onPress();
    });

    expect(deleteAsyncMock).toHaveBeenCalledWith('file:///mock/documents/audio_99.m4a', { idempotent: true });
    expect(deleteAsyncMock).toHaveBeenCalledWith('file:///mock/documents/image_99.jpg', { idempotent: true });
    alertSpy.mockRestore();
  });

  it('3. Al insertar una imagen con URI sin extensión clara o con query params, sanitiza la extensión a jpg/png válida', async () => {
    const copyMock = FileSystem.copyAsync as jest.Mock;
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'content://media/picker/12345?width=800&fmt=weird' }],
    });

    const note = await createNote('Nota Foto', 'Texto inicial');
    const { getByText, getByTestId } = await renderAuth([note]);

    fireEvent.press(getByText('Nota Foto'));
    await waitFor(() => expect(getByTestId('editor-insert-image-button')).toBeTruthy());

    await act(async () => {
      fireEvent.press(getByTestId('editor-insert-image-button'));
    });

    await waitFor(() => expect(copyMock).toHaveBeenCalled());
    const destUri: string = copyMock.mock.calls[0][0].to;
    expect(destUri).toMatch(/image_\d+\.jpg$/);
    expect(destUri).not.toContain('?');
  });
});
