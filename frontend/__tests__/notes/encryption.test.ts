import * as FileSystem from 'expo-file-system/legacy';
import { encryption, decryptFile, encryptFile } from '../../src/notes/encryption';

describe('Encryption Utils', () => {
  const ORIGINAL_KEY = 'test-session-key-32chars-long-value!';

  beforeEach(() => {
    jest.clearAllMocks();
    encryption.setSessionKey(ORIGINAL_KEY);
  });

  afterAll(() => {
    encryption.setSessionKey(ORIGINAL_KEY);
  });

  it('Should define encrypt and decrypt', () => {
    expect(typeof encryption.encrypt).toBe('function');
    expect(typeof encryption.decrypt).toBe('function');
  });

  it('Should encrypt and decrypt correctly', () => {
    const originalText = 'Mensaje secreto en el Bunker';
    const encrypted = encryption.encrypt(originalText);
    const decrypted = encryption.decrypt(encrypted);
    expect(decrypted).toBe(originalText);
  });

  it('Should encrypt and decrypt Unicode and emojis correctly', () => {
    const originalText = 'Nota segura con acentos áéíóú, eñes ñ, y emojis 😊🔥🔒';
    const encrypted = encryption.encrypt(originalText);
    const decrypted = encryption.decrypt(encrypted);
    expect(decrypted).toBe(originalText);
  });

  describe('Fase 1 Data-Loss Hardening — Crypto Integrity Guards', () => {
    it('encryptVerified should encrypt and verify round-trip integrity', () => {
      const token = 'ghp_1234567890abcdef_SUPER_SECRET_TOKEN';
      const cipher = encryption.encryptVerified(token);
      expect(cipher).not.toBe(token);
      expect(encryption.decrypt(cipher)).toBe(token);
    });

    it('encryptVerified should throw if round-trip decryption does not match plaintext', () => {
      const decryptSpy = jest.spyOn(encryption, 'decrypt').mockReturnValueOnce('');
      expect(() => encryption.encryptVerified('token-critico')).toThrow(
        /integrity|integridad/i
      );
      decryptSpy.mockRestore();
    });

    it('decryptStrict should throw when sessionKey is missing', () => {
      const cipher = encryption.encrypt('secreto');
      encryption.clearSessionKey();
      expect(() => encryption.decryptStrict(cipher)).toThrow(/encryption key in session|session key/i);
    });

    it('decryptStrict should throw instead of returning empty string on wrong key or corrupted ciphertext', () => {
      const cipher = encryption.encrypt('mi-token-secreto');
      encryption.setSessionKey('otra-clave-completamente-distinta-32!');
      expect(() => encryption.decryptStrict(cipher)).toThrow(/decrypt|descifra/i);
    });

    it('decryptStrict should return empty string legitimately for empty ciphertext', () => {
      expect(encryption.decryptStrict('')).toBe('');
    });

    it('decryptFile should throw and NEVER write a 0-byte temp file when decryption fails', async () => {
      const readMock = FileSystem.readAsStringAsync as jest.Mock;
      const writeMock = FileSystem.writeAsStringAsync as jest.Mock;
      readMock.mockResolvedValueOnce('U2FsdGVkX1-corrupted-or-wrong-key-ciphertext');

      await expect(
        decryptFile('file:///mock/documents/audio_123.m4a.enc')
      ).rejects.toThrow();

      expect(writeMock).not.toHaveBeenCalled();
    });

    it('encryptFile should verify encrypted output and not delete original if write fails', async () => {
      const readMock = FileSystem.readAsStringAsync as jest.Mock;
      const writeMock = FileSystem.writeAsStringAsync as jest.Mock;
      const deleteMock = FileSystem.deleteAsync as jest.Mock;

      readMock.mockResolvedValueOnce('SGVsbG8gV29ybGQ=');
      writeMock.mockRejectedValueOnce(new Error('Disk full'));

      await expect(encryptFile('file:///mock/documents/audio_1.m4a')).rejects.toThrow('Disk full');
      expect(deleteMock).not.toHaveBeenCalled();
    });
  });
});
