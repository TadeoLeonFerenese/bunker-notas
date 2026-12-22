import { useFonts, Inter_400Regular, Inter_600SemiBold } from '@expo-google-fonts/inter';
import { Roboto_400Regular, Roboto_700Bold } from '@expo-google-fonts/roboto';
import { SpaceMono_400Regular } from '@expo-google-fonts/space-mono';
import React, { useState, useRef, useEffect } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  TextInput,
  Modal,
  StyleSheet,
  Pressable,
  SafeAreaView,
  Alert,
  useWindowDimensions,
  useColorScheme,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  LayoutAnimation,
  UIManager,
  ActivityIndicator,
  FlatList,
  Image,
  Animated,
  AppState,
  Switch,
} from 'react-native';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}
import { StatusBar } from 'expo-status-bar';
import { BlurView } from 'expo-blur';
import { MaterialIcons, MaterialCommunityIcons } from '@expo/vector-icons';
import { Audio } from 'expo-av';
import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system/legacy';
import LoginScreen from './src/screens/LoginScreen';
import { NoteCard, NOTE_COLORS, NOTE_ILLUSTRATIONS } from './src/notes/NoteCard';
import { MarkdownRenderer } from './src/notes/MarkdownRenderer';
import { withObservables } from '@nozbe/watermelondb/react';
import { database } from './src/database';
import NoteModel from './src/database/Note';
import { ThemeProvider, useTheme, ThemeType } from './src/theme/ThemeContext';
import { encryption, encryptFile, decryptFile } from './src/notes/encryption';
import { backupService } from './src/backup/BackupService';
import { GoogleDriveService, GoogleDriveStatus } from './src/backup/GoogleDriveService';
import { AIService, AIProvider, extractJsonFromResponse } from './src/ai/AIService';
import { ReminderService } from './src/notes/ReminderService';
import { ReminderFeedbackModal, ReminderFeedbackState } from './src/notes/ReminderFeedbackModal';
import * as Notifications from 'expo-notifications';
import DateTimePicker from '@react-native-community/datetimepicker';
import * as Linking from 'expo-linking';
import { useShareIntent, ShareIntentProvider } from 'expo-share-intent';
import AsyncStorage from '@react-native-async-storage/async-storage';

type FilterType = 'all' | 'marked' | 'secure';
type ViewMode = 'list' | 'grid';

// Tiempo de gracia en segundo plano antes de limpiar la clave de sesión y bloquear la bóveda (30s)
export const AUTO_LOCK_TIMEOUT_MS = 30000;

/**
 * Placeholder rotativo aislado en su propio componente memoizado para que el intervalo
 * de 3.8s jamás fuerce re-renders de todo AppContent mientras el usuario edita notas.
 */
const AnimatedSearchPlaceholder = React.memo(({ color, fontFamily, active }: { color: string; fontFamily: string; active: boolean }) => {
  const [index, setIndex] = useState(0);
  const opacity = useRef(new Animated.Value(1)).current;
  const translateX = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!active) return;
    const interval = setInterval(() => {
      Animated.parallel([
        Animated.timing(opacity, {
          toValue: 0,
          duration: 300,
          useNativeDriver: true,
        }),
        Animated.timing(translateX, {
          toValue: -15,
          duration: 300,
          useNativeDriver: true,
        }),
      ]).start(() => {
        setIndex(prev => (prev === 0 ? 1 : 0));
        translateX.setValue(15);
        Animated.parallel([
          Animated.timing(opacity, {
            toValue: 1,
            duration: 300,
            useNativeDriver: true,
          }),
          Animated.timing(translateX, {
            toValue: 0,
            duration: 300,
            useNativeDriver: true,
          }),
        ]).start();
      });
    }, 3800);

    return () => clearInterval(interval);
  }, [active, opacity, translateX]);

  return (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: 36,
        right: 36,
        top: 0,
        bottom: 0,
        justifyContent: 'center',
        alignItems: 'center',
        zIndex: 1,
      }}
    >
      <Animated.View style={{ opacity, transform: [{ translateX }], alignItems: 'center' }}>
        <Text
          style={{
            color,
            fontSize: 15,
            fontFamily,
            includeFontPadding: false,
            textAlign: 'center',
          }}
        >
          {index === 0 ? 'Buscar Notas' : 'Bunker Notas'}
        </Text>
      </Animated.View>
    </View>
  );
});

export const AppContent = ({ notes }: { notes: NoteModel[] }) => {
  const { width, height } = useWindowDimensions();
  const { COLORS, isDark, theme, setTheme, customBackground, setCustomBackground } = useTheme();

  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [filter, setFilter] = useState<FilterType>('all');
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [isSearchFocused, setIsSearchFocused] = useState(false);

  // Refs actualizadas sincrónicamente para listeners nativos (notificaciones y AppState) sin stale closures
  const notesRef = useRef<NoteModel[]>(notes);
  notesRef.current = notes;
  const isAuthenticatedRef = useRef<boolean>(isAuthenticated);
  isAuthenticatedRef.current = isAuthenticated;
  const handleNotePressRef = useRef<(noteId: string) => void>(() => {});
  const performAutosaveRef = useRef<(options?: { flush?: boolean }) => Promise<void>>(async () => {});
  const closeCreateModalRef = useRef<() => void>(() => {});
  const backgroundedAtRef = useRef<number | null>(null);
  const suppressAutoLockRef = useRef<boolean>(false);

  useEffect(() => {
    AsyncStorage.getItem('@bunker_view_mode').then(mode => {
      if (mode === 'grid' || mode === 'list') {
        setViewMode(mode);
      }
    }).catch(e => console.log('Error loading view mode', e));
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;
    const loadAiConfig = async () => {
      try {
        const { getSecureCredential, storeSecureCredential } = require('./src/notes/encryption');
        const validProviders: AIProvider[] = ['gemini', 'groq', 'openrouter', 'openai'];
        const rawProvider = await getSecureCredential('app_ai_provider');
        const storedProvider: AIProvider = validProviders.includes(rawProvider as any) ? (rawProvider as AIProvider) : 'gemini';
        
        let storedKey = await getSecureCredential(`app_ai_key_${storedProvider}`);
        const storedModel = await getSecureCredential(`app_ai_model_${storedProvider}`);
        
        // Retrocompatibilidad: Migración de la clave legacy
        const legacyKey = await getSecureCredential('app_ai_key');
        if (legacyKey) {
          if (!storedKey) {
            await storeSecureCredential(`app_ai_key_${storedProvider}`, legacyKey);
            storedKey = legacyKey;
          }
        }

        setAiProvider(storedProvider);
        setHasSavedAiKey(!!(storedKey && storedKey.trim()));
        setAiKey('');
        setAiModel(sanitizeModel(storedProvider, storedModel));
      } catch (e) {
        console.log('Error loading AI config', e);
      }
    };
    loadAiConfig();
  }, [isAuthenticated]);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [isEditingNote, setIsEditingNote] = useState(false);
  const [decryptedEditorImages, setDecryptedEditorImages] = useState<Record<string, string>>({});
  const [showDashboardAiModal, setShowDashboardAiModal] = useState(false);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [isBiometricAvailable, setIsBiometricAvailable] = useState(false);
  const [showBurgerMenu, setShowBurgerMenu] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [backupModalVisible, setBackupModalVisible] = useState(false);
  const [googleStatus, setGoogleStatus] = useState<GoogleDriveStatus>({
    isConnected: false,
    userEmail: null,
    lastBackupAt: null,
  });
  const [backupLoading, setBackupLoading] = useState(false);
  const [autoBackupEnabled, setAutoBackupEnabled] = useState(false);
  const [backupMediaEnabled, setBackupMediaEnabled] = useState(false);
  const [backupFrequency, setBackupFrequency] = useState<'manual' | 'daily' | 'weekly'>('manual');
  const [googleClientId, setGoogleClientId] = useState('');
  const [googleClientSecret, setGoogleClientSecret] = useState('');
  const [googleRedirectUri, setGoogleRedirectUri] = useState('');
  const [showAdvancedBackup, setShowAdvancedBackup] = useState(false);

  const getFallbackModelsForProvider = (p: AIProvider): string[] => {
    if (p === 'gemini') return ['gemini-3.5-flash', 'gemini-3.6-flash', 'gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'];
    if (p === 'groq') return ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'];
    if (p === 'openrouter') return ['openrouter/free', 'deepseek/deepseek-chat', 'deepseek/deepseek-r1', 'google/gemma-4-31b-it:free'];
    return ['gpt-4o-mini', 'gpt-4o', 'o3-mini'];
  };

  const sanitizeModel = (p: AIProvider, m?: string | null): string => {
    if (!m || m.trim() === '') {
      if (p === 'groq') return 'llama-3.3-70b-versatile';
      if (p === 'gemini') return 'gemini-3.5-flash';
      if (p === 'openrouter') return 'openrouter/free';
      return 'gpt-4o-mini';
    }
    const trimmed = m.trim();
    if (p === 'gemini' && (trimmed === 'gemini-2.5-flash' || trimmed === 'gemini-2.0-flash')) return 'gemini-3.5-flash';
    if (p === 'groq' && (trimmed === 'llama-3.1-8b-instant' || trimmed === 'mixtral-8x7b-32768')) return 'llama-3.3-70b-versatile';
    if (p === 'openrouter' && (trimmed === 'command-r' || trimmed === 'gpt-4o-mini' || trimmed === 'deepseek/deepseek-r1:free')) return 'openrouter/free';
    return trimmed;
  };

  useEffect(() => {
    if (!isAuthenticated) return;
    const loadGoogleSettings = async () => {
      try {
        const status = await GoogleDriveService.getStatus();
        setGoogleStatus(status);

        const savedClientId = await AsyncStorage.getItem('@bunker_google_client_id');
        if (savedClientId) {
          GoogleDriveService.setClientId(savedClientId);
          setGoogleClientId(savedClientId);
        } else {
          setGoogleClientId(GoogleDriveService.getClientId());
        }

        const { getSecureCredential } = require('./src/notes/encryption');
        const savedSecret = await getSecureCredential('google_drive_client_secret');
        if (savedSecret) {
          GoogleDriveService.setClientSecret(savedSecret);
          setGoogleClientSecret(savedSecret);
        }

        const savedRedirectUri = await AsyncStorage.getItem('@bunker_google_redirect_uri');
        if (savedRedirectUri) {
          GoogleDriveService.setRedirectUri(savedRedirectUri);
          setGoogleRedirectUri(savedRedirectUri);
        }

        const auto = await AsyncStorage.getItem('@bunker_auto_backup_enabled');
        setAutoBackupEnabled(auto === 'true');

        const media = await AsyncStorage.getItem('@bunker_backup_media_enabled');
        setBackupMediaEnabled(media === 'true');

        const freq = await AsyncStorage.getItem('@bunker_backup_frequency');
        if (freq) {
          setBackupFrequency(freq as any);
        }
      } catch (e) {
        console.log('Error al cargar la configuración de Google Drive', e);
      }
    };
    loadGoogleSettings();
  }, [isAuthenticated]);
  const [aiPrompt, setAiPrompt] = useState('');
  const [isAiLoading, setIsAiLoading] = useState(false);
  const [aiConfigModal, setAiConfigModal] = useState(false);
  const [aiProvider, setAiProvider] = useState<AIProvider>('gemini');
  const [aiKey, setAiKey] = useState('');
  const [hasSavedAiKey, setHasSavedAiKey] = useState(false);
  const [aiModel, setAiModel] = useState('');
  const [discoveredModels, setDiscoveredModels] = useState<string[]>(['gemini-3.5-flash', 'gemini-3.6-flash', 'gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash']);
  const [showModelDropdown, setShowModelDropdown] = useState(false);
  const [isDiscoveringModels, setIsDiscoveringModels] = useState(false);
  const [isValidatingKey, setIsValidatingKey] = useState(false);
  const [isAiRecording, setIsAiRecording] = useState(false);
  const [aiRecording, setAiRecording] = useState<Audio.Recording | null>(null);
  const aiRecordingRef = useRef<Audio.Recording | null>(null);

  const loadModelsForProvider = async (provider: AIProvider, currentKey?: string) => {
    try {
      setIsDiscoveringModels(true);
      const { getSecureCredential } = require('./src/notes/encryption');
      const { AIService } = require('./src/ai/AIService');
      const keyToUse = currentKey !== undefined ? currentKey : (aiKey || (await getSecureCredential(`app_ai_key_${provider}`)) || '');
      const result = await AIService.listAvailableModels(keyToUse, provider);
      const fallbacks = getFallbackModelsForProvider(provider);
      const merged = Array.from(new Set([...(result.models || []), ...fallbacks]));
      setDiscoveredModels(merged);
      if (result.recommended && (!aiModel || !merged.includes(aiModel))) {
        setAiModel(result.recommended);
      }
    } catch (e) {
      console.warn('Error discovering models', e);
      setDiscoveredModels(getFallbackModelsForProvider(provider));
    } finally {
      setIsDiscoveringModels(false);
    }
  };

  const handleSelectAiProvider = async (provider: AIProvider) => {
    setAiProvider(provider);
    setShowModelDropdown(false);
    setDiscoveredModels(getFallbackModelsForProvider(provider));
    try {
      const { getSecureCredential } = require('./src/notes/encryption');
      const key = await getSecureCredential(`app_ai_key_${provider}`);
      const model = await getSecureCredential(`app_ai_model_${provider}`);
      setHasSavedAiKey(!!(key && key.trim()));
      setAiKey('');
      const initialModel = sanitizeModel(provider, model);
      setAiModel(initialModel);
      loadModelsForProvider(provider, key || '');
    } catch (e) {
      console.log('Error switching AI provider credentials', e);
      setHasSavedAiKey(false);
      setAiKey('');
      setAiModel(sanitizeModel(provider, ''));
      loadModelsForProvider(provider, '');
    }
  };

  const handleApiKeyChange = (text: string) => {
    setAiKey(text);
    const { detectProviderFromKey } = require('./src/ai/AIService');
    const detected = detectProviderFromKey(text);
    if (detected && detected !== aiProvider) {
      handleSelectAiProvider(detected);
    } else if (text.trim().length >= 10) {
      loadModelsForProvider(aiProvider, text);
    }
  };

  useEffect(() => {
    if (aiConfigModal) {
      const loadProviderKey = async () => {
        try {
          const { getSecureCredential } = require('./src/notes/encryption');
          const key = await getSecureCredential(`app_ai_key_${aiProvider}`);
          const model = await getSecureCredential(`app_ai_model_${aiProvider}`);
          setHasSavedAiKey(!!(key && key.trim()));
          setAiKey('');
          setDiscoveredModels(getFallbackModelsForProvider(aiProvider));
          setAiModel(sanitizeModel(aiProvider, model));
          loadModelsForProvider(aiProvider, key || '');
        } catch (e) {
          console.log('Error loading provider key on modal open', e);
        }
      };
      loadProviderKey();
    }
  }, [aiConfigModal, aiProvider]);
  const authActionRef = useRef<'open' | 'delete'>('open');
  const contentInputRef = useRef<any>(null);
  const readScrollViewRef = useRef<ScrollView | null>(null);
  const editScrollViewRef = useRef<ScrollView | null>(null);
  const editorScrollYRef = useRef<number>(0);
  const [isKeyboardVisible, setIsKeyboardVisible] = useState(false);
  const currentSelectionRef = useRef({ start: 0, end: 0 });
  
  const [pendingExternalNote, setPendingExternalNote] = useState<{
    title: string;
    content: string;
    audioUri?: string | null;
    imageUri?: string | null;
  } | null>(null);
  const initialUrl = Linking.useURL();
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntent();

  useEffect(() => {
    if (customBackground) {
      const checkFile = async () => {
        try {
          const info = await FileSystem.getInfoAsync(customBackground);
          console.log(`[Background Debug] File: ${customBackground}. Exists: ${info.exists}. Size: ${info.exists ? info.size : 'N/A'}`);
        } catch (err) {
          console.error('[Background Debug] Error checking file:', err);
        }
      };
      checkFile();
    } else {
      console.log('[Background Debug] customBackground is null');
    }
  }, [customBackground]);

  // Manejo de Deep Linking
  useEffect(() => {
    const handleUrl = async (url: string) => {
      const { hostname, path, queryParams } = Linking.parse(url);
      if (path === 'create' || hostname === 'create') {
        const title = queryParams?.title as string || '';
        const content = queryParams?.content as string || '';
        if (title || content) {
          setPendingExternalNote({ title, content });
        }
      } else if (path === 'oauth' || hostname === 'oauth') {
        const code = queryParams?.code as string;
        if (code) {
          try {
            setBackupLoading(true);
            const email = await GoogleDriveService.handleAuthRedirect(url);
            setGoogleStatus(prev => ({
              ...prev,
              isConnected: true,
              userEmail: email,
            }));
            Alert.alert('Éxito', `Conectado a Google Drive como: ${email}`);
          } catch (err: any) {
            Alert.alert('Error de Conexión', err.message || 'No se pudo conectar a Google Drive.');
          } finally {
            setBackupLoading(false);
          }
        }
      }
    };

    if (initialUrl) {
      handleUrl(initialUrl);
    }

    let subscription: { remove: () => void } | null = null;
    if (Linking && typeof Linking.addEventListener === 'function') {
      subscription = Linking.addEventListener('url', (event: { url: string }) => {
        handleUrl(event.url);
      });
    }

    return () => {
      if (subscription) {
        subscription.remove();
      }
    };
  }, [initialUrl]);

  // Manejo de Share Intent
  useEffect(() => {
    const handleShare = async () => {
      if (!hasShareIntent) return;

      const sharedText = shareIntent?.text || shareIntent?.webUrl;
      const sharedFiles = shareIntent?.files;

      if (sharedFiles && sharedFiles.length > 0) {
        const file = sharedFiles[0];
        const mime = file.mimeType || '';
        const isAudio = mime.startsWith('audio/') || /\.(mp3|m4a|wav|ogg|aac|flac)$/i.test(file.path || '');
        const isImage = mime.startsWith('image/') || /\.(jpg|jpeg|png|gif|webp|heic)$/i.test(file.path || '');

        try {
          const extension = file.fileName?.split('.').pop() || (isAudio ? 'm4a' : 'jpg');
          const localFileName = `shared_${Date.now()}.${extension}`;
          const localUri = FileSystem.documentDirectory + localFileName;

          await FileSystem.copyAsync({
            from: file.path,
            to: localUri,
          });

          if (isAudio) {
            setPendingExternalNote({
              title: 'Audio Compartido',
              content: sharedText || '',
              audioUri: localUri,
            });
          } else if (isImage) {
            setPendingExternalNote({
              title: 'Imagen Compartida',
              content: (sharedText ? sharedText + '\n\n' : '') + `![Imagen Compartida](${localUri})`,
              imageUri: localUri,
            });
          } else {
            setPendingExternalNote({
              title: 'Nota Compartida',
              content: sharedText || `Archivo compartido: ${file.fileName}`,
            });
          }
        } catch (err) {
          console.error('[ShareIntent] Error procesando archivo compartido:', err);
          Alert.alert('Error', 'No se pudo procesar el archivo compartido.');
        }
      } else if (sharedText) {
        setPendingExternalNote({ title: 'Nota Compartida', content: sharedText });
      }

      resetShareIntent();
    };

    handleShare();
  }, [hasShareIntent, shareIntent, resetShareIntent]);

  // Compuerta de seguridad: Mostrar modal solo si está autenticado.
  // SIEMPRE resetea editingNoteId a null para crear una nota NUEVA y jamás sobrescribir una nota abierta (privada o común).
  useEffect(() => {
    if (isAuthenticated && pendingExternalNote) {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
        saveTimeoutRef.current = null;
      }

      const incoming = pendingExternalNote;
      setPendingExternalNote(null);

      const openSharedNote = async () => {
        // Si había otra nota abierta con cambios pendientes, la guardamos primero antes de cambiar a la nota compartida
        if (noteStateRef.current.showCreateModal && isDirtyRef.current) {
          try {
            await performAutosave({ flush: true });
          } catch (e) {
            console.error('[ShareIntent] Error guardando nota previa antes de abrir nota compartida:', e);
          }
        }

        const nextAudio = incoming.audioUri || null;
        originalAudioUriRef.current = null;
        loadedContentSnapshotRef.current = '';

        setEditingNoteId(null);
        setNewNoteTitle(incoming.title);
        setNewNoteContent(incoming.content);
        setRecordedAudioUri(nextAudio);
        setNewNoteSecure(false); // Por defecto no encriptada para que el usuario elija
        setNewNoteColor('default');
        setNewNoteIllustration('none');
        setNewNoteReminderAt(null);
        setNewNoteCalendarEventId(null);
        setIsEditingNote(true);

        noteStateRef.current = {
          title: incoming.title,
          content: incoming.content,
          isSecure: false,
          color: 'default',
          illustration: 'none',
          audioUri: nextAudio,
          editingNoteId: null,
          showCreateModal: true,
          reminderAt: null,
          calendarEventId: null,
        };
        dirtyFieldsRef.current = {
          title: true,
          content: true,
          audio: !!nextAudio,
          meta: true,
        };
        isDirtyRef.current = true;
        setShowCreateModal(true);
      };

      openSharedNote();
    }
  }, [isAuthenticated, pendingExternalNote]);

  useEffect(() => {
    const checkBiometrics = async () => {
      try {
        const LocalAuthentication = require('expo-local-authentication');
        const hasHardware = await LocalAuthentication.hasHardwareAsync();
        const isEnrolled = await LocalAuthentication.isEnrolledAsync();
        setIsBiometricAvailable(hasHardware && isEnrolled);
      } catch (e) {
        console.log(e);
      }
    };
    checkBiometrics();

    // Inicializar canal de notificaciones Android y listener de tap (solo nativo, usando ref fresca sin stale closure)
    let subscription: any = null;
    if (Platform.OS !== 'web') {
      ReminderService.setupNotificationChannel().catch(() => {});
      subscription = Notifications.addNotificationResponseReceivedListener(response => {
        const noteId = response.notification.request.content.data?.noteId;
        if (noteId && typeof noteId === 'string') {
          handleNotePressRef.current(noteId);
        }
      });
    }

    return () => {
      if (subscription) {
        subscription.remove();
      }
      if (biometricTimeoutRef.current) {
        clearTimeout(biometricTimeoutRef.current);
        biometricTimeoutRef.current = null;
      }
      if (aiRecordingRef.current) {
        aiRecordingRef.current.stopAndUnloadAsync().catch(() => {});
        aiRecordingRef.current = null;
      }
    };
  }, []);

  // Create Note State
  const [newNoteTitle, setNewNoteTitle] = useState('');
  const [newNoteContent, setNewNoteContent] = useState('');
  const [newNoteSecure, setNewNoteSecure] = useState(false);
  const [newNoteColor, setNewNoteColor] = useState('default');
  const [newNoteIllustration, setNewNoteIllustration] = useState('none');
  const [newNoteReminderAt, setNewNoteReminderAt] = useState<number | null>(null);
  const [newNoteCalendarEventId, setNewNoteCalendarEventId] = useState<string | null>(null);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showDatePickerNative, setShowDatePickerNative] = useState(false);
  const [reminderFeedback, setReminderFeedback] = useState<ReminderFeedbackState | null>(null);
  const [reminderSelectedDate, setReminderSelectedDate] = useState<Date>(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
    return d;
  });
  const [reminderTimeSlot, setReminderTimeSlot] = useState<'morning' | 'afternoon' | 'night' | 'custom'>('morning');
  const [hourInputText, setHourInputText] = useState<string>('09');
  const [minuteInputText, setMinuteInputText] = useState<string>('00');

  const updateReminderDateAndText = (newDate: Date) => {
    setReminderSelectedDate(newDate);
    setHourInputText(String(newDate.getHours()).padStart(2, '0'));
    setMinuteInputText(String(newDate.getMinutes()).padStart(2, '0'));
  };
  const [activeToolbar, setActiveToolbar] = useState<'format' | 'color' | 'doodle' | 'ai' | null>(null);
  // Audio State & Refs
  const [recording, setRecording] = useState<Audio.Recording | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [recordedAudioUri, setRecordedAudioUri] = useState<string | null>(null);
  const [playbackSound, setPlaybackSound] = useState<Audio.Sound | null>(null);
  const [isPlaybackPlaying, setIsPlaybackPlaying] = useState(false);
  const [playbackDuration, setPlaybackDuration] = useState(0);
  const [playbackPosition, setPlaybackPosition] = useState(0);
  const recordingIntervalRef = useRef<any>(null);
  const recordingRef = useRef<Audio.Recording | null>(null);
  const playbackDidFinishRef = useRef<boolean>(false);

  // Autosave System (con dirty tracking por campo, mutex single-flight y guardia anti-pérdida de datos)
  const saveTimeoutRef = useRef<any>(null);
  const dirtyFieldsRef = useRef({
    title: false,
    content: false,
    audio: false,
    meta: false,
  });
  const isDirtyRef = useRef(false);
  const originalAudioUriRef = useRef<string | null>(null);
  const loadedContentSnapshotRef = useRef<string>('');
  const isSavingRef = useRef(false);
  const pendingSaveRef = useRef(false);
  const activeSavePromiseRef = useRef<Promise<void> | null>(null);
  const isClosingModalRef = useRef(false);
  const isOpeningNoteRef = useRef(false);
  const biometricTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isBiometricRunningRef = useRef(false);

  const noteStateRef = useRef({
    title: newNoteTitle,
    content: newNoteContent,
    isSecure: newNoteSecure,
    color: newNoteColor,
    illustration: newNoteIllustration,
    audioUri: recordedAudioUri,
    editingNoteId: editingNoteId,
    showCreateModal: showCreateModal,
    reminderAt: newNoteReminderAt,
    calendarEventId: newNoteCalendarEventId,
  });

  const resetDirtyState = () => {
    dirtyFieldsRef.current = {
      title: false,
      content: false,
      audio: false,
      meta: false,
    };
    isDirtyRef.current = false;
  };

  const handleTitleChange = (text: string) => {
    setNewNoteTitle(text);
    noteStateRef.current.title = text;
    dirtyFieldsRef.current.title = true;
    isDirtyRef.current = true;
  };

  const handleContentChange = (text: string) => {
    setNewNoteContent(text);
    noteStateRef.current.content = text;
    dirtyFieldsRef.current.content = true;
    isDirtyRef.current = true;
  };

  const handleColorChange = (colorVal: string) => {
    setNewNoteColor(colorVal);
    noteStateRef.current.color = colorVal;
    dirtyFieldsRef.current.meta = true;
    isDirtyRef.current = true;
  };

  const handleIllustrationChange = (illusVal: string) => {
    setNewNoteIllustration(illusVal);
    noteStateRef.current.illustration = illusVal;
    dirtyFieldsRef.current.meta = true;
    isDirtyRef.current = true;
  };

  const handleSecureChange = (secureVal: boolean) => {
    setNewNoteSecure(secureVal);
    noteStateRef.current.isSecure = secureVal;
    dirtyFieldsRef.current.meta = true;
    dirtyFieldsRef.current.content = true;
    dirtyFieldsRef.current.audio = true;
    isDirtyRef.current = true;
  };

  const runAutosaveOnce = async () => {
    if (recordingRef.current || recording || isRecording) {
      await stopAndPersistRecording();
    }

    const {
      title,
      content,
      isSecure,
      color,
      illustration,
      audioUri,
      editingNoteId: currentEditingId,
      showCreateModal: isModalVisible,
      reminderAt,
      calendarEventId,
    } = noteStateRef.current;

    // Si el modal ya no está visible o no hay cambios sucios, NO escribimos en SQLite
    if (!isModalVisible || !isDirtyRef.current) return;

    const dirtySnapshot = { ...dirtyFieldsRef.current };

    // Si es nota nueva y está completamente vacía, no creamos basura en DB
    if (!title.trim() && !content.trim() && !audioUri && !currentEditingId) {
      return;
    }

    const isNewNote = !currentEditingId;
    const shouldProcessContent = isNewNote || dirtySnapshot.content;
    const shouldProcessAudio = isNewNote || dirtySnapshot.audio;

    let finalAudioUri = shouldProcessAudio
      ? audioUri
      : (originalAudioUriRef.current ?? audioUri);
    let finalContent = content.trim();

    if (isSecure) {
      if (!encryption.hasSessionKey()) {
        throw new Error('No encryption key in session. Please unlock the app first.');
      }

      // 1. Encriptar audio SOLO si el audio fue modificado o es nota nueva
      if (shouldProcessAudio && audioUri && !audioUri.endsWith('.enc')) {
        let fileToEncrypt = audioUri;
        if (audioUri.includes('/cache/') || audioUri.includes('temp_')) {
          const extension = audioUri.split('.').pop() || 'm4a';
          const permanentPlainPath = FileSystem.documentDirectory + `audio_${Date.now()}.${extension}`;
          await FileSystem.copyAsync({ from: audioUri, to: permanentPlainPath });
          fileToEncrypt = permanentPlainPath;
        }
        const encPath = await encryptFile(fileToEncrypt);
        finalAudioUri = encPath;
        originalAudioUriRef.current = encPath;
      }

      // 2. Encriptar imágenes en markdown content SOLO si el contenido fue modificado o es nota nueva
      if (shouldProcessContent) {
        const matches = finalContent.match(/!\[.*?\]\((file:\/\/.*?)\)/g);
        if (matches) {
          for (const match of matches) {
            const urlMatch = match.match(/\((file:\/\/.*?)\)/);
            if (urlMatch && urlMatch[1] && !urlMatch[1].endsWith('.enc')) {
              const plainUri = urlMatch[1];
              try {
                const encPath = await encryptFile(plainUri);
                finalContent = finalContent.replace(plainUri, encPath);
              } catch (e) {
                console.error('[Autosave] Error encriptando imagen:', plainUri, e);
              }
            }
          }
          if (finalContent !== content.trim()) {
            setNewNoteContent(finalContent);
            noteStateRef.current.content = finalContent;
          }
        }
      }
    } else {
      // Nota común: desencriptar o mover de caché SOLO si el audio cambió
      if (shouldProcessAudio) {
        if (audioUri && audioUri.endsWith('.enc')) {
          try {
            const decPath = await decryptFile(audioUri);
            const extension = audioUri.match(/\.([a-zA-Z0-9]+)\.enc$/)?.[1] || 'm4a';
            const permanentPath = FileSystem.documentDirectory + `audio_${Date.now()}.${extension}`;
            await FileSystem.moveAsync({ from: decPath, to: permanentPath });
            finalAudioUri = permanentPath;
            originalAudioUriRef.current = permanentPath;
            setRecordedAudioUri(permanentPath);
            noteStateRef.current.audioUri = permanentPath;
            await FileSystem.deleteAsync(audioUri, { idempotent: true });
          } catch (e) {
            console.error('[Autosave] Error desencriptando audio al quitar seguridad:', e);
          }
        } else if (finalAudioUri && finalAudioUri.includes('/cache/')) {
          try {
            const extension = finalAudioUri.split('.').pop() || 'm4a';
            const permanentPath = FileSystem.documentDirectory + `audio_${Date.now()}.${extension}`;
            await FileSystem.moveAsync({ from: finalAudioUri, to: permanentPath });
            finalAudioUri = permanentPath;
            originalAudioUriRef.current = permanentPath;
            setRecordedAudioUri(permanentPath);
            noteStateRef.current.audioUri = permanentPath;
          } catch (e) {
            console.error('[Autosave] Error moviendo audio de caché a permanente:', e);
          }
        }
      }

      // Desencriptar imágenes si el contenido cambió y se quitó seguridad
      if (shouldProcessContent) {
        const matches = finalContent.match(/!\[.*?\]\((file:\/\/.*?\.enc)\)/g);
        if (matches) {
          for (const match of matches) {
            const urlMatch = match.match(/\((file:\/\/.*?\.enc)\)/);
            if (urlMatch && urlMatch[1]) {
              const encUri = urlMatch[1];
              try {
                const decPath = await decryptFile(encUri);
                const extension = encUri.match(/\.([a-zA-Z0-9]+)\.enc$/)?.[1] || 'jpg';
                const permanentPath = FileSystem.documentDirectory + `image_${Date.now()}.${extension}`;
                await FileSystem.moveAsync({ from: decPath, to: permanentPath });
                finalContent = finalContent.replace(encUri, permanentPath);
                await FileSystem.deleteAsync(encUri, { idempotent: true });
              } catch (e) {
                console.error('[Autosave] Error desencriptando imagen al quitar seguridad:', encUri, e);
              }
            }
          }
          if (finalContent !== content.trim()) {
            setNewNoteContent(finalContent);
            noteStateRef.current.content = finalContent;
          }
        }
      }
    }

    const titleToStore = title.trim() || 'Sin título';
    let contentToStore: string | undefined;

    if (shouldProcessContent) {
      if (isSecure) {
        // Cifrado con verificación round-trip obligatoria antes de tocar SQLite
        contentToStore = typeof encryption.encryptVerified === 'function'
          ? encryption.encryptVerified(finalContent)
          : encryption.encrypt(finalContent);
      } else {
        contentToStore = finalContent;
      }
    }

    await database.write(async () => {
      if (currentEditingId) {
        const note = await database.get<NoteModel>('notes').find(currentEditingId);
        await note.update((n: any) => {
          if (dirtySnapshot.title) {
            n.title = titleToStore;
          }
          if (shouldProcessContent && contentToStore !== undefined) {
            // Guardia final anti-sobrescritura: si la nota segura tenía contenido no vacío y el contenido no fue editado, jamás se pisa
            n.content = contentToStore;
          }
          if (dirtySnapshot.meta || note.isSecure !== isSecure) {
            n.isSecure = isSecure;
            n.color = color;
            n.illustration = illustration;
            n.reminderAt = reminderAt;
            n.calendarEventId = calendarEventId;
          }
          if (shouldProcessAudio) {
            n.audioUri = finalAudioUri || '';
          }
        });
        console.log('[Autosave] Nota actualizada en DB:', currentEditingId);
      } else {
        const initialContentToStore = contentToStore ?? (isSecure
          ? (typeof encryption.encryptVerified === 'function'
              ? encryption.encryptVerified(finalContent)
              : encryption.encrypt(finalContent))
          : finalContent);
        const newNote = await database.get<NoteModel>('notes').create((note: any) => {
          note.title = titleToStore;
          note.content = initialContentToStore;
          note.isSecure = isSecure;
          note.isMarked = false;
          note.audioUri = finalAudioUri || '';
          note.color = color;
          note.illustration = illustration;
          note.reminderAt = reminderAt;
          note.calendarEventId = calendarEventId;
        });
        noteStateRef.current.editingNoteId = newNote.id;
        setEditingNoteId(newNote.id);
        console.log('[Autosave] Nueva nota creada con ID:', newNote.id);
      }
    });

    if (shouldProcessContent) {
      loadedContentSnapshotRef.current = finalContent;
    }

    // Limpiar solo los dirty flags cuyos valores NO volvieron a cambiar mientras se escribía en DB
    if (dirtySnapshot.title && noteStateRef.current.title === title) {
      dirtyFieldsRef.current.title = false;
    }
    if (dirtySnapshot.content && noteStateRef.current.content === content) {
      dirtyFieldsRef.current.content = false;
    }
    if (dirtySnapshot.audio && noteStateRef.current.audioUri === audioUri) {
      dirtyFieldsRef.current.audio = false;
    }
    if (
      dirtySnapshot.meta &&
      noteStateRef.current.isSecure === isSecure &&
      noteStateRef.current.color === color &&
      noteStateRef.current.illustration === illustration &&
      noteStateRef.current.reminderAt === reminderAt &&
      noteStateRef.current.calendarEventId === calendarEventId
    ) {
      dirtyFieldsRef.current.meta = false;
    }

    isDirtyRef.current =
      dirtyFieldsRef.current.title ||
      dirtyFieldsRef.current.content ||
      dirtyFieldsRef.current.audio ||
      dirtyFieldsRef.current.meta;
  };

  const performAutosave = async (options?: { flush?: boolean }) => {
    if (isSavingRef.current) {
      pendingSaveRef.current = true;
      if (options?.flush && activeSavePromiseRef.current) {
        await activeSavePromiseRef.current;
        if (isDirtyRef.current && noteStateRef.current.showCreateModal) {
          await performAutosave({ flush: true });
        }
      }
      return;
    }

    isSavingRef.current = true;
    const savePromise = (async () => {
      try {
        do {
          pendingSaveRef.current = false;
          await runAutosaveOnce();
        } while (pendingSaveRef.current && isDirtyRef.current && noteStateRef.current.showCreateModal);
      } catch (err) {
        console.error('[Autosave] Error al guardar en DB:', err);
        throw err;
      } finally {
        isSavingRef.current = false;
        activeSavePromiseRef.current = null;
      }
    })();

    activeSavePromiseRef.current = savePromise;
    await savePromise;
  };
  performAutosaveRef.current = performAutosave;

  useEffect(() => {
    if (!showCreateModal || !isDirtyRef.current) return;

    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
    }

    saveTimeoutRef.current = setTimeout(() => {
      saveTimeoutRef.current = null;
      performAutosave().catch(err => {
        console.error('[Autosave Debounce] Error:', err);
      });
    }, 1000);

    return () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
        saveTimeoutRef.current = null;
      }
    };
  }, [newNoteTitle, newNoteContent, newNoteSecure, newNoteColor, newNoteIllustration, recordedAudioUri, newNoteReminderAt, newNoteCalendarEventId, showCreateModal]);

  const insertMarkdown = (marker: string) => {
    const text = newNoteContent;
    const rawStart = currentSelectionRef.current.start;
    const rawEnd = currentSelectionRef.current.end;
    const start = Math.max(0, Math.min(rawStart, text.length));
    const end = Math.max(start, Math.min(rawEnd, text.length));

    const before = text.substring(0, start);
    const selected = text.substring(start, end);
    const after = text.substring(end);

    let inserted = '';
    let nextCursor = start;

    const defaultText = 'Texto';
    const content = selected || defaultText;

    if (marker === 'bold') {
      inserted = `**${content}**`;
      nextCursor = start + inserted.length;
    } else if (marker === 'italic') {
      inserted = `*${content}*`;
      nextCursor = start + inserted.length;
    } else if (marker === 'underline') {
      inserted = `__${content}__`;
      nextCursor = start + inserted.length;
    } else if (marker === 'list') {
      inserted = `${before.length > 0 && !before.endsWith('\n') ? '\n' : ''}- ${content}`;
      nextCursor = start + inserted.length;
    }

    const newContent = before + inserted + after;
    handleContentChange(newContent);
    currentSelectionRef.current = { start: nextCursor, end: nextCursor };

    // Mantener el foco en el editor después de aplicar formato desde la barra
    setTimeout(() => {
      contentInputRef.current?.focus?.();
    }, 30);
  };

  // Keyboard Focus & Auto-Scroll Handling
  useEffect(() => {
    const showSub = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      () => {
        setIsKeyboardVisible(true);
      }
    );
    const hideSub = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => {
        setIsKeyboardVisible(false);
      }
    );
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const handleInputFocus = () => {
    setIsKeyboardVisible(true);
  };

  // Audio Lifecycle cleanup
  useEffect(() => {
    return () => {
      cleanupAudio();
    };
  }, []);

  const cleanupAudio = async (markAudioDirty = false) => {
    if (recordingIntervalRef.current) {
      clearInterval(recordingIntervalRef.current);
      recordingIntervalRef.current = null;
    }
    const activeRec = recordingRef.current || recording;
    if (activeRec) {
      try {
        await activeRec.stopAndUnloadAsync();
      } catch (e) {}
      recordingRef.current = null;
      setRecording(null);
    }
    if (playbackSound) {
      try {
        await playbackSound.unloadAsync();
      } catch (e) {}
      setPlaybackSound(null);
    }
    playbackDidFinishRef.current = false;
    const currentAudio = noteStateRef.current.audioUri || recordedAudioUri;
    const originalAudio = originalAudioUriRef.current;
    if (markAudioDirty) {
      const toDelete = Array.from(new Set([currentAudio, originalAudio].filter(
        (u): u is string => !!u && (u.startsWith('file://') || u.startsWith('/'))
      )));
      for (const fileUri of toDelete) {
        try {
          await FileSystem.deleteAsync(fileUri, { idempotent: true });
        } catch (e) {}
      }
    } else if (currentAudio && currentAudio.includes('temp_')) {
      try {
        await FileSystem.deleteAsync(currentAudio, { idempotent: true });
      } catch (e) {}
    }
    setIsRecording(false);
    setRecordingDuration(0);
    setRecordedAudioUri(null);
    setIsPlaybackPlaying(false);
    setPlaybackDuration(0);
    setPlaybackPosition(0);
    if (markAudioDirty) {
      noteStateRef.current.audioUri = null;
      originalAudioUriRef.current = null;
      dirtyFieldsRef.current.audio = true;
      isDirtyRef.current = true;
    }
  };

  const startRecording = async () => {
    try {
      const permission = await Audio.requestPermissionsAsync();
      if (permission.status !== 'granted') {
        Alert.alert('Permiso denegado', 'Se necesita acceso al micrófono para grabar audios.');
        return;
      }

      // Liberar cualquier reproducción o grabación previa antes de iniciar una nueva
      if (playbackSound) {
        try {
          await playbackSound.unloadAsync();
        } catch (e) {}
        setPlaybackSound(null);
        setIsPlaybackPlaying(false);
        setPlaybackPosition(0);
        setPlaybackDuration(0);
      }
      playbackDidFinishRef.current = false;

      if (recordingRef.current) {
        try {
          await recordingRef.current.stopAndUnloadAsync();
        } catch (e) {}
        recordingRef.current = null;
      }

      await Audio.setAudioModeAsync({
        allowsRecordingIOS: true,
        playsInSilentModeIOS: true,
      });

      const newRecording = new Audio.Recording();
      await newRecording.prepareToRecordAsync({
        android: {
          extension: '.m4a',
          outputFormat: 2, // MPEG_4
          audioEncoder: 3, // AAC
          sampleRate: 44100,
          numberOfChannels: 2,
          bitRate: 128000,
        },
        ios: {
          extension: '.m4a',
          audioQuality: 127, // MAX
          sampleRate: 44100,
          numberOfChannels: 2,
          bitRate: 128000,
          linearPCMBitDepth: 16,
          linearPCMIsBigEndian: false,
          linearPCMIsFloat: false,
        },
        web: {},
      });
      await newRecording.startAsync();
      recordingRef.current = newRecording;
      setRecording(newRecording);
      setIsRecording(true);
      setRecordingDuration(0);

      recordingIntervalRef.current = setInterval(() => {
        setRecordingDuration((prev) => prev + 1);
      }, 1000);
    } catch (err) {
      console.error('Failed to start recording', err);
      Alert.alert('Error', 'No se pudo iniciar la grabación de audio.');
    }
  };

  const stopAndPersistRecording = async (): Promise<string | null> => {
    try {
      const activeRec = recordingRef.current || recording;
      if (!activeRec) return noteStateRef.current.audioUri || recordedAudioUri;
      setIsRecording(false);
      if (recordingIntervalRef.current) {
        clearInterval(recordingIntervalRef.current);
        recordingIntervalRef.current = null;
      }
      recordingRef.current = null;
      setRecording(null);

      await activeRec.stopAndUnloadAsync();
      const rawUri = activeRec.getURI();

      try {
        await Audio.setAudioModeAsync({
          allowsRecordingIOS: false,
          playsInSilentModeIOS: true,
        });
      } catch (e) {}

      if (!rawUri) return null;

      let finalPath = rawUri;
      if (Platform.OS !== 'web' && FileSystem.documentDirectory) {
        const cleanPath = rawUri.split('?')[0].split('#')[0];
        const rawExt = cleanPath.includes('.') ? cleanPath.split('.').pop()?.toLowerCase() : '';
        const extension = rawExt && /^(m4a|mp3|wav|ogg|aac|webm|caf|3gp)$/.test(rawExt) ? rawExt : 'm4a';
        const permanentPath = FileSystem.documentDirectory + `audio_${Date.now()}.${extension}`;
        try {
          await FileSystem.moveAsync({ from: rawUri, to: permanentPath });
          const info = await FileSystem.getInfoAsync(permanentPath);
          if (info.exists) {
            finalPath = permanentPath;
          }
        } catch (e) {
          console.warn('Could not move audio file from cache to documentDirectory, fallback to rawUri:', e);
        }
      }

      playbackDidFinishRef.current = false;
      setRecordedAudioUri(finalPath);
      noteStateRef.current.audioUri = finalPath;
      dirtyFieldsRef.current.audio = true;
      isDirtyRef.current = true;
      return finalPath;
    } catch (err) {
      console.error('Failed to stop and persist recording', err);
      return null;
    }
  };

  const stopRecording = async () => {
    await stopAndPersistRecording();
  };

  const handlePlayAudio = async (uri: string) => {
    try {
      let targetUri = uri;
      if (targetUri.endsWith('.enc')) {
        targetUri = await decryptFile(targetUri);
      }
      await Audio.setAudioModeAsync({
        allowsRecordingIOS: false,
        playsInSilentModeIOS: true,
        playThroughEarpieceAndroid: false,
        shouldDuckAndroid: true,
      });

      if (playbackSound && isPlaybackPlaying) {
        await playbackSound.pauseAsync();
        setIsPlaybackPlaying(false);
      } else if (playbackSound) {
        if (playbackDidFinishRef.current) {
          playbackDidFinishRef.current = false;
          if (typeof (playbackSound as any).replayAsync === 'function') {
            await (playbackSound as any).replayAsync();
          } else {
            await playbackSound.setPositionAsync(0);
            await playbackSound.playAsync();
          }
        } else {
          await playbackSound.playAsync();
        }
        setIsPlaybackPlaying(true);
      } else {
        playbackDidFinishRef.current = false;
        const { sound: newSound } = await Audio.Sound.createAsync(
          { uri: targetUri },
          { shouldPlay: true }
        );
        setPlaybackSound(newSound);
        setIsPlaybackPlaying(true);
        newSound.setOnPlaybackStatusUpdate((status: any) => {
          if (status.isLoaded) {
            setPlaybackPosition(status.positionMillis || 0);
            setPlaybackDuration(status.durationMillis || 0);
            if (status.didJustFinish) {
              playbackDidFinishRef.current = true;
              setIsPlaybackPlaying(false);
              setPlaybackPosition(0);
            }
          }
        });
      }
    } catch (err) {
      console.error('Error playing sound', err);
      Alert.alert('Error', 'No se pudo reproducir el audio.');
    }
  };

  const stopAudio = async () => {
    if (playbackSound) {
      try {
        await playbackSound.stopAsync();
      } catch (e) {}
      playbackDidFinishRef.current = true;
      setIsPlaybackPlaying(false);
      setPlaybackPosition(0);
    }
  };

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  const formatMs = (ms: number) => {
    return formatTime(Math.floor(ms / 1000));
  };

  const toggleSecureNote = () => {
    if (!newNoteSecure) {
      if (!encryption.hasSessionKey()) {
        Alert.alert(
          'Acceso no configurado',
          'Para encriptar esta nota, primero debes desbloquear la sesión de seguridad o configurar un PIN.'
        );
        return;
      }
      handleSecureChange(true);
    } else {
      handleSecureChange(false);
    }
  };

  const handleCloseCreateModal = async () => {
    if (isClosingModalRef.current) return;
    isClosingModalRef.current = true;

    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
    }

    if (recordingRef.current || recording || isRecording) {
      await stopAndPersistRecording();
    }

    const hadEdits = isDirtyRef.current;

    if (hadEdits || isSavingRef.current) {
      try {
        // Guardamos de forma serializada/coalesced antes de cerrar
        await performAutosave({ flush: true });
      } catch (err) {
        isClosingModalRef.current = false;
        console.error('[CloseModal] Error guardando la nota al cerrar:', err);
        Alert.alert(
          'Error al Guardar',
          'Hubo un problema al guardar la nota de forma segura. ¿Deseas salir de todas formas?',
          [
            { text: 'Cancelar', style: 'cancel' },
            {
              text: 'Salir sin Guardar',
              style: 'destructive',
              onPress: async () => {
                await cleanupAudio(false);
                closeCreateModal();
              },
            },
          ]
        );
        return;
      }
    }

    // Solo borramos si el usuario efectivamente editó la nota dejándola totalmente vacía (nunca por estado obsoleto en modo lectura)
    const { title, content, audioUri, editingNoteId: finalEditingId } = noteStateRef.current;
    if (hadEdits && !title.trim() && !content.trim() && !audioUri && !originalAudioUriRef.current && finalEditingId) {
      try {
        const note = await database.get<NoteModel>('notes').find(finalEditingId);
        try {
          await ReminderService.clearAllReminders(finalEditingId, (note as any).calendarEventId);
        } catch (err) {
          console.error('[Autosave] Error al borrar recordatorios de nota vacía:', err);
        }
        await database.write(async () => {
          await note.destroyPermanently();
        });
        console.log('[Autosave] Eliminada nota vacía de la base de datos al cerrar');
      } catch (err) {
        console.error('[Autosave] Error al limpiar nota vacía:', err);
      }
    }

    await cleanupAudio(false);
    closeCreateModal();
  };

  // Auth Handling
  const handleLoginSuccess = async (pin: string, preDerivedKey?: string) => {
    try {
      if (preDerivedKey) {
        encryption.setSessionKey(preDerivedKey);
        setIsAuthenticated(true);
        return;
      }
      const { getSecureCredential, storeSecureCredential } = require('./src/notes/encryption');
      let derivedKey = await getSecureCredential('app_derived_key');
      if (!derivedKey && pin) {
        let salt = await getSecureCredential('app_encryption_salt');
        if (!salt) {
          salt = 'bunker-default-salt-value-for-device-migrations';
        }
        const CryptoJS = require('crypto-js');
        derivedKey = CryptoJS.PBKDF2(pin, salt, { keySize: 256/32, iterations: 1000 }).toString();
        await storeSecureCredential('app_derived_key', derivedKey);
      }
      if (!derivedKey) {
        Alert.alert('Error de seguridad', 'No se pudo obtener la clave de cifrado. Por favor ingresá tu PIN manualmente.');
        return;
      }
      encryption.setSessionKey(derivedKey);
      setIsAuthenticated(true);
    } catch (e) {
      console.error('[Auth] Error al derivar la clave de sesión:', e);
      Alert.alert('Error de seguridad', 'No se pudo inicializar la sesión cifrada. Intentá nuevamente.');
    }
  };

  const openEditModal = async (note: NoteModel) => {
    if (isOpeningNoteRef.current) return;
    isOpeningNoteRef.current = true;

    try {
      let content = note.content || '';
      const rawAudioUri = note.audioUri || null;
      let playbackAudioUri: string | null = rawAudioUri;

      if (note.isSecure) {
        if (!encryption.hasSessionKey()) {
          console.error('[Editor] No session key available to decrypt secure note');
          Alert.alert('Error de seguridad', 'No hay clave de sesión activa para desencriptar la nota.');
          return;
        }
        try {
          const decrypted = typeof encryption.decryptStrict === 'function'
            ? encryption.decryptStrict(note.content || '')
            : encryption.decrypt(note.content || '');
          if (note.content && note.content.trim().length > 0 && !decrypted) {
            console.error('[Editor] Decryption produced empty string for non-empty note content. Aborting to protect data.');
            Alert.alert('Error de descifrado', 'No se pudo descifrar el contenido de la nota. Por seguridad no se abrirá para evitar sobreescribir tus datos.');
            return;
          }
          content = decrypted;
        } catch (e) {
          // Log Zero-Knowledge seguro: únicamente metadata booleana y longitud (jamás payload ni claves)
          const rawLen = (note.content || '').length;
          const looksLikeOpenSSL = (note.content || '').startsWith('U2Fsd');
          console.error('[Editor] Failed to decrypt note content', {
            hasSessionKey: encryption.hasSessionKey(),
            looksLikeOpenSSL,
            ciphertextLength: rawLen,
          });
          Alert.alert(
            'Error de descifrado',
            looksLikeOpenSSL
              ? 'No se pudo descifrar esta nota con el PIN/clave actual (posiblemente fue cifrada con otra clave o salt). Por seguridad no se abrirá para evitar sobrescribir tus datos.'
              : 'El contenido guardado de esta nota no tiene formato cifrado válido. Por seguridad no se abrirá para evitar sobrescribir tus datos.'
          );
          return;
        }
        if (playbackAudioUri && playbackAudioUri.endsWith('.enc')) {
          try {
            playbackAudioUri = await decryptFile(playbackAudioUri);
          } catch (e) {
            console.error('[Editor] Failed to decrypt audio in editor', e);
            playbackAudioUri = rawAudioUri;
          }
        }
      }

      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
        saveTimeoutRef.current = null;
      }

      let preloadedDuration = 0;
      if (playbackAudioUri && !playbackAudioUri.endsWith('.enc')) {
        try {
          const { sound: tempSound, status } = await Audio.Sound.createAsync({ uri: playbackAudioUri }, { shouldPlay: false });
          if (status.isLoaded && status.durationMillis) {
            preloadedDuration = status.durationMillis;
          }
          await tempSound.unloadAsync();
        } catch (e) {
          console.log('[Editor] Could not preload audio duration:', e);
        }
      }

      const colorVal = (note as any).color || 'default';
      const illustrationVal = (note as any).illustration || 'none';
      const reminderAtVal = ((note as any).reminderAt && (note as any).reminderAt > Date.now()) ? (note as any).reminderAt : null;
      const calendarEventVal = (note as any).calendarEventId || null;

      originalAudioUriRef.current = rawAudioUri;
      loadedContentSnapshotRef.current = content;
      editorScrollYRef.current = 0;
      playbackDidFinishRef.current = false;
      currentSelectionRef.current = { start: content.length, end: content.length };
      resetDirtyState();
      isClosingModalRef.current = false;
      setDecryptedEditorImages(prev => {
        Object.values(prev).forEach(uri => {
          if (uri && uri.includes('temp_')) {
            FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
          }
        });
        return {};
      });

      // Actualización síncrona atómica de noteStateRef antes de abrir el modal
      noteStateRef.current = {
        title: note.title || '',
        content: content,
        isSecure: note.isSecure,
        color: colorVal,
        illustration: illustrationVal,
        audioUri: playbackAudioUri,
        editingNoteId: note.id,
        showCreateModal: true,
        reminderAt: reminderAtVal,
        calendarEventId: calendarEventVal,
      };

      setNewNoteTitle(note.title || '');
      setNewNoteContent(content);
      setNewNoteSecure(note.isSecure);
      setRecordedAudioUri(playbackAudioUri);
      setPlaybackPosition(0);
      setPlaybackDuration(preloadedDuration);
      setNewNoteColor(colorVal);
      setNewNoteIllustration(illustrationVal);
      setNewNoteReminderAt(reminderAtVal);
      setNewNoteCalendarEventId(calendarEventVal);
      setEditingNoteId(note.id);
      setIsEditingNote(false);
      setShowCreateModal(true);
    } finally {
      isOpeningNoteRef.current = false;
    }
  };

  const cancelBiometricPrompt = () => {
    if (biometricTimeoutRef.current) {
      clearTimeout(biometricTimeoutRef.current);
      biometricTimeoutRef.current = null;
    }
  };

  const executeAuthAction = async (note: NoteModel) => {
    cancelBiometricPrompt();
    setPinModalVisible(false);
    setPendingNote(null);

    if (authActionRef.current === 'delete') {
      deleteNote(note.id);
      return;
    }

    await openEditModal(note);
  };

  const handleNotePress = (noteId: string) => {
    const note = notesRef.current.find(n => n.id === noteId);
    if (!note) return;

    if (note.isSecure) {
      authActionRef.current = 'open';
      showPinInput(note);
    } else {
      openEditModal(note);
    }
  };
  handleNotePressRef.current = handleNotePress;

  const tryBiometricAuth = async (note: NoteModel) => {
    if (isBiometricRunningRef.current) return;
    isBiometricRunningRef.current = true;
    suppressAutoLockRef.current = true;
    try {
      const LocalAuthentication = require('expo-local-authentication');
      const hasHardware = await LocalAuthentication.hasHardwareAsync();
      const isEnrolled = await LocalAuthentication.isEnrolledAsync();
      if (!hasHardware || !isEnrolled) return;

      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: 'Desbloquea la nota encriptada',
        fallbackLabel: 'Usar PIN',
        cancelLabel: 'Cancelar',
      });
      
      if (result.success) {
        const { getSecureCredential } = require('./src/notes/encryption');
        let derivedKey = await getSecureCredential('app_derived_key');
        if (!derivedKey) {
          const savedPin = await getSecureCredential('app_user_pin');
          let salt = await getSecureCredential('app_encryption_salt');
          if (savedPin) {
            if (!salt) salt = 'bunker-default-salt-value-for-device-migrations';
            const CryptoJS = require('crypto-js');
            derivedKey = CryptoJS.PBKDF2(savedPin, salt, { keySize: 256/32, iterations: 1000 }).toString();
          }
        }
        if (derivedKey) {
          encryption.setSessionKey(derivedKey);
        }
        await executeAuthAction(note);
      }
    } catch (error) {
      console.log(error);
    } finally {
      isBiometricRunningRef.current = false;
      suppressAutoLockRef.current = false;
    }
  };

  // PIN Handling
  const [pinModalVisible, setPinModalVisible] = useState(false);
  const [pendingNote, setPendingNote] = useState<NoteModel | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [hasStoredPin, setHasStoredPin] = useState(false);

  const closePinModal = () => {
    cancelBiometricPrompt();
    setPinModalVisible(false);
    setPendingNote(null);
    setPinInput('');
  };

  const showPinInput = async (note: NoteModel) => {
    cancelBiometricPrompt();
    setPendingNote(note);
    setPinInput('');

    try {
      const { getSecureCredential } = require('./src/notes/encryption');
      const storedHash = await getSecureCredential('app_pin_hash');
      setHasStoredPin(!!storedHash);
    } catch (e) {
      setHasStoredPin(false);
    }

    setPinModalVisible(true);

    const { Platform } = require('react-native');
    if (Platform.OS !== 'web') {
      biometricTimeoutRef.current = setTimeout(() => {
        biometricTimeoutRef.current = null;
        tryBiometricAuth(note);
      }, 300);
    }
  };

  const validatePinAndOpen = async () => {
    if (pinInput.length !== 6) {
      Alert.alert('PIN inválido', 'El PIN debe tener exactamente 6 dígitos.');
      return;
    }

    cancelBiometricPrompt();

    try {
      const { getSecureCredential, verifyPin, storeSecureCredential, hashPin } = require('./src/notes/encryption');
      const storedHash = await getSecureCredential('app_pin_hash');

      if (!storedHash) {
        // Registro dinámico del primer PIN
        const salt = Math.random().toString(36).substring(2, 10) + Math.random().toString(36).substring(2, 10);
        const hash = await hashPin(pinInput, salt);
        const CryptoJS = require('crypto-js');
        const derivedKey = CryptoJS.PBKDF2(pinInput, salt, { keySize: 256/32, iterations: 1000 }).toString();
        await storeSecureCredential('app_encryption_salt', salt);
        await storeSecureCredential('app_user_pin', pinInput);
        await storeSecureCredential('app_pin_hash', hash);
        await storeSecureCredential('app_derived_key', derivedKey);
        setHasStoredPin(true);
        Alert.alert('PIN Registrado', 'Has definido tu PIN de seguridad para las notas.');
        
        encryption.setSessionKey(derivedKey);

        if (pendingNote) {
          await executeAuthAction(pendingNote);
        }
      } else {
        // Validar PIN real contra llavero seguro
        let salt = await getSecureCredential('app_encryption_salt');
        if (!salt) {
          salt = 'bunker-default-salt-value-for-device-migrations';
        }
        const isValid = await verifyPin(pinInput, storedHash, salt);
        if (isValid) {
          let derivedKey = await getSecureCredential('app_derived_key');
          if (!derivedKey) {
            const CryptoJS = require('crypto-js');
            derivedKey = CryptoJS.PBKDF2(pinInput, salt, { keySize: 256/32, iterations: 1000 }).toString();
            await storeSecureCredential('app_derived_key', derivedKey);
          }
          encryption.setSessionKey(derivedKey);

          if (pendingNote) {
            await executeAuthAction(pendingNote);
          }
        } else {
          Alert.alert('PIN Incorrecto', 'El PIN ingresado no coincide.');
          setPinInput('');
        }
      }
    } catch (error) {
      Alert.alert('Error', 'No se pudo validar el PIN de seguridad.');
    }
  };

  // Auto-submit en el modal de nota cuando el PIN llega a 6 dígitos
  useEffect(() => {
    if (pinInput.length === 6) {
      validatePinAndOpen();
    }
  }, [pinInput]);

  // Note Operations (WatermelonDB)
  const handleNoteLongPress = (noteId: string) => {
    Alert.alert('Opciones', '¿Qué quieres hacer?', [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Eliminar', style: 'destructive', onPress: () => {
          const note = notes.find(n => n.id === noteId);
          if (note?.isSecure) {
             authActionRef.current = 'delete';
             showPinInput(note);
          } else {
             deleteNote(noteId);
          }
      }},
    ]);
  };

  const handleToggleMark = async (noteId: string, isMarked: boolean) => {
    const note = notes.find(n => n.id === noteId);
    if (!note) return;
    await database.write(async () => {
      await note.update((n: any) => {
        n.isMarked = isMarked;
      });
    });
  };

  const handleReminderPress = () => {
    if (newNoteReminderAt) {
      updateReminderDateAndText(new Date(newNoteReminderAt));
    } else {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      updateReminderDateAndText(d);
    }
    setShowDatePicker(true);
  };

  const handleDeleteReminderFromModal = async () => {
    const noteId = editingNoteId;
    if (noteId) {
      await ReminderService.clearAllReminders(noteId, newNoteCalendarEventId || undefined);
      await database.write(async () => {
        const dbNote = await database.get<NoteModel>('notes').find(noteId);
        await dbNote.update((n: any) => {
          n.reminderAt = null;
          n.calendarEventId = null;
        });
      });
    }
    setNewNoteReminderAt(null);
    setNewNoteCalendarEventId(null);
    noteStateRef.current.reminderAt = null;
    noteStateRef.current.calendarEventId = null;
    setShowDatePicker(false);
    setReminderFeedback({
      type: 'deleted',
      title: 'Recordatorio eliminado',
      message: 'Ya no recibirás alertas ni avisos de calendario para esta nota.',
    });
  };

  const applyReminderDate = async (finalDate: Date) => {
    if (finalDate.getTime() <= Date.now()) {
      const now = new Date();
      const isSameDay = finalDate.getDate() === now.getDate() &&
                        finalDate.getMonth() === now.getMonth() &&
                        finalDate.getFullYear() === now.getFullYear();
      setReminderFeedback({
        type: 'warning',
        title: isSameDay ? 'Hora pasada' : 'Fecha inválida',
        message: isSameDay
          ? 'No podés seleccionar una hora que ya pasó el día de hoy. Elegí una hora futura.'
          : 'El recordatorio debe ser en una fecha y hora futuras.',
      });
      return;
    }

    let noteId = editingNoteId || noteStateRef.current.editingNoteId;
    if (!noteId) {
      isDirtyRef.current = true;
      await performAutosave({ flush: true });
      noteId = noteStateRef.current.editingNoteId;
      if (!noteId) {
        setReminderFeedback({
          type: 'warning',
          title: 'Nota vacía',
          message: 'Escribí un título o contenido para guardar la nota antes de agregar un recordatorio.',
        });
        return;
      }
    }

    const { notificationId, calendarEventId, permissionDenied } = await ReminderService.scheduleReminder(
      noteId,
      newNoteTitle || 'Recordatorio de Bunker',
      newNoteSecure ? 'Toca para abrir tu nota segura.' : (newNoteContent.substring(0, 100) || 'Toca para abrir tu nota.'),
      finalDate,
      true,
      newNoteCalendarEventId || undefined
    );

    if (permissionDenied || (!notificationId && !calendarEventId && Platform.OS !== 'web')) {
      setShowDatePicker(false);
      setReminderFeedback({
        type: 'permission',
        title: 'Permiso requerido',
        message: 'No se pudo programar el recordatorio. Activá las notificaciones y alarmas exactas para Bunker Notas en los ajustes de tu dispositivo.',
      });
      return;
    }

    const reminderTs = finalDate.getTime();
    setNewNoteReminderAt(reminderTs);
    setNewNoteCalendarEventId(calendarEventId);
    noteStateRef.current.reminderAt = reminderTs;
    noteStateRef.current.calendarEventId = calendarEventId;
    dirtyFieldsRef.current.meta = true;
    isDirtyRef.current = true;
    await performAutosave({ flush: true });

    setShowDatePicker(false);
    setReminderFeedback({
      type: 'scheduled',
      title: '¡Recordatorio programado!',
      scheduledDate: finalDate,
      noteTitle: newNoteTitle || 'Nota sin título',
      isSecure: newNoteSecure,
      syncedToCalendar: !!calendarEventId,
    });
  };

  const closeCreateModal = () => {
    Keyboard.dismiss();
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
    }
    resetDirtyState();
    originalAudioUriRef.current = null;
    loadedContentSnapshotRef.current = '';
    isClosingModalRef.current = false;
    noteStateRef.current = {
      title: '',
      content: '',
      isSecure: false,
      color: 'default',
      illustration: 'none',
      audioUri: null,
      editingNoteId: null,
      showCreateModal: false,
      reminderAt: null,
      calendarEventId: null,
    };
    setIsKeyboardVisible(false);
    setIsEditingNote(false);
    setActiveToolbar(null);
    setShowCreateModal(false);
    setNewNoteTitle('');
    setNewNoteContent('');
    setNewNoteSecure(false);
    setNewNoteColor('default');
    setNewNoteIllustration('none');
    setNewNoteReminderAt(null);
    setNewNoteCalendarEventId(null);
    setRecordedAudioUri(null);
    setEditingNoteId(null);
    setDecryptedEditorImages(prev => {
      Object.values(prev).forEach(uri => {
        if (uri && uri.includes('temp_')) {
          FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
        }
      });
      return {};
    });
  };
  closeCreateModalRef.current = closeCreateModal;

  const deleteNote = async (noteId: string) => {
    const note = notesRef.current.find(n => n.id === noteId);
    if (!note) return;
    try {
      await ReminderService.clearAllReminders(noteId, (note as any).calendarEventId);
    } catch (err) {
      console.error('Error al borrar recordatorios de nota eliminada:', err);
    }

    // Limpiar archivos multimedia locales asociados en disco (audio e imágenes embebidas)
    try {
      const filesToDelete = new Set<string>();
      const noteAudio = note.audioUri;
      if (noteAudio && (noteAudio.startsWith('file://') || noteAudio.startsWith('/'))) {
        filesToDelete.add(noteAudio);
      }

      let rawContent = note.content || '';
      if (note.isSecure && rawContent && encryption.hasSessionKey()) {
        try {
          rawContent = typeof encryption.decryptStrict === 'function'
            ? encryption.decryptStrict(rawContent)
            : encryption.decrypt(rawContent);
        } catch (e) {
          rawContent = '';
        }
      }

      const imgRegex = /!\[[^\]]*\]\(((?:file:\/\/|\/)[^)]+)\)/g;
      let match: RegExpExecArray | null;
      while ((match = imgRegex.exec(rawContent)) !== null) {
        if (match[1]) {
          filesToDelete.add(match[1]);
        }
      }

      for (const fileUri of filesToDelete) {
        await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => {});
      }
    } catch (err) {
      console.warn('[DeleteNote] Error limpiando archivos multimedia en disco:', err);
    }

    await database.write(async () => {
      await note.destroyPermanently();
    });
  };

  const handleExport = async () => {
    suppressAutoLockRef.current = true;
    try {
      setBackupModalVisible(false);
      const path = await backupService.exportNotes();
      await backupService.shareBackup(path);
    } catch (e: any) {
      Alert.alert('Error', e.message || 'No se pudo exportar las notas');
    } finally {
      suppressAutoLockRef.current = false;
    }
  };

  const handleImport = async () => {
    suppressAutoLockRef.current = true;
    try {
      setBackupModalVisible(false);
      const count = await backupService.pickAndImport();
      if (count > 0) {
        Alert.alert('Importado', `Se importaron ${count} nota${count !== 1 ? 's' : ''} correctamente`);
      }
    } catch (e: any) {
      Alert.alert('Error', e.message || 'No se pudo importar el archivo');
    } finally {
      suppressAutoLockRef.current = false;
    }
  };

  const handleBackupAction = () => {
    setBackupModalVisible(true);
  };

  const handleGoogleConnect = async () => {
    suppressAutoLockRef.current = true;
    try {
      await GoogleDriveService.initiateAuth();
    } catch (e: any) {
      Alert.alert('Error', 'No se pudo iniciar el flujo de vinculación de Google.');
    } finally {
      suppressAutoLockRef.current = false;
    }
  };

  const handleGoogleDisconnect = async () => {
    Alert.alert('Desvincular Cuenta', '¿Estás seguro de que quieres desvincular tu cuenta de Google Drive?', [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Desvincular',
        style: 'destructive',
        onPress: async () => {
          try {
            setBackupLoading(true);
            await GoogleDriveService.logout();
            setGoogleStatus({
              isConnected: false,
              userEmail: null,
              lastBackupAt: null,
            });
            Alert.alert('Éxito', 'Cuenta de Google Drive desvinculada.');
          } catch (e: any) {
            Alert.alert('Error', 'No se pudo desvincular la cuenta.');
          } finally {
            setBackupLoading(false);
          }
        }
      }
    ]);
  };

  const handleGoogleBackupNow = async () => {
    if (!encryption.hasSessionKey()) {
      Alert.alert('Bóveda Bloqueada', 'Por favor, ingresá tu PIN para desbloquear la app antes de realizar la copia de seguridad.');
      return;
    }

    try {
      setBackupLoading(true);
      const encrypted = await backupService.exportEncryptedBackup();
      
      // Subimos el JSON de notas cifrado
      await GoogleDriveService.uploadFile('bunker_backup.enc', encrypted);

      // Si está habilitado el backup de multimedia, sincronizamos de forma incremental
      if (backupMediaEnabled) {
        await backupService.syncMultimediaToDrive(true);
      }

      const now = new Date().toISOString();
      await AsyncStorage.setItem('@bunker_google_last_backup_at', now);
      setGoogleStatus(prev => ({
        ...prev,
        lastBackupAt: now,
      }));

      Alert.alert('Copia Completada', 'Tu copia de seguridad cifrada se subió a Google Drive con éxito.');
    } catch (e: any) {
      Alert.alert('Error de Backup', e.message || 'No se pudo completar la copia de seguridad.');
    } finally {
      setBackupLoading(false);
    }
  };

  const handleGoogleRestore = async () => {
    if (!encryption.hasSessionKey()) {
      Alert.alert('Bóveda Bloqueada', 'Por favor, ingresá tu PIN para desbloquear la app antes de restaurar la copia de seguridad.');
      return;
    }

    Alert.alert(
      'Restaurar Copia',
      'Esta acción importará las notas de tu copia en Google Drive. ¿Quieres continuar?',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Restaurar',
          onPress: async () => {
            try {
              setBackupLoading(true);
              // Descargamos el JSON de backup encriptado
              const encrypted = await GoogleDriveService.downloadFile('bunker_backup.enc');
              
              // Importamos notas
              const count = await backupService.importEncryptedBackup(encrypted);

              // Descargamos multimedia si la opción está habilitada
              if (backupMediaEnabled) {
                // Para descargar los audios, leemos el payload desencriptado temporalmente
                const decrypted = encryption.decrypt(encrypted);
                if (decrypted) {
                  const data = JSON.parse(decrypted);
                  if (data && Array.isArray(data.notes)) {
                    await backupService.downloadMultimediaFromDrive(data.notes);
                  }
                }
              }

              Alert.alert('Restaurado con Éxito', `Se importaron ${count} notas y sus audios correspondientes.`);
            } catch (e: any) {
              Alert.alert('Error al Restaurar', e.message || 'No se pudo descargar o importar el respaldo.');
            } finally {
              setBackupLoading(false);
            }
          }
        }
      ]
    );
  };

  useEffect(() => {
    const handleBackgroundBackup = async () => {
      try {
        const auto = await AsyncStorage.getItem('@bunker_auto_backup_enabled');
        if (auto !== 'true') return;

        const status = await GoogleDriveService.getStatus();
        if (!status.isConnected) return;

        if (!encryption.hasSessionKey()) return; // Si la bóveda está bloqueada, no hay sessionKey

        const freq = await AsyncStorage.getItem('@bunker_backup_frequency') || 'manual';
        if (freq === 'manual') return;

        const lastStr = await AsyncStorage.getItem('@bunker_google_last_backup_at');
        if (lastStr) {
          const lastTime = new Date(lastStr).getTime();
          const nowTime = Date.now();
          const diffMs = nowTime - lastTime;
          
          if (freq === 'daily' && diffMs < 24 * 60 * 60 * 1000) return; // Menos de 1 día
          if (freq === 'weekly' && diffMs < 7 * 24 * 60 * 60 * 1000) return; // Menos de 1 semana
        }

        // Realizamos la copia de seguridad silenciosa
        const encrypted = await backupService.exportEncryptedBackup();
        await GoogleDriveService.uploadFile('bunker_backup.enc', encrypted);

        const mediaEnabled = await AsyncStorage.getItem('@bunker_backup_media_enabled');
        if (mediaEnabled === 'true') {
          await backupService.syncMultimediaToDrive(true);
        }

        const now = new Date().toISOString();
        await AsyncStorage.setItem('@bunker_google_last_backup_at', now);
        setGoogleStatus(prev => ({
          ...prev,
          lastBackupAt: now,
        }));
        console.log('[Background Backup] Copia de seguridad en segundo plano completada con éxito.');
      } catch (err) {
        console.warn('[Background Backup] Error en backup automático en background:', err);
      }
    };

    const subscription = AppState.addEventListener('change', (nextAppState) => {
      if (nextAppState === 'background') {
        const onBackground = async () => {
          // 1. Flush inmediato de ediciones pendientes antes de que el SO suspenda el proceso
          if (noteStateRef.current.showCreateModal && isDirtyRef.current) {
            if (saveTimeoutRef.current) {
              clearTimeout(saveTimeoutRef.current);
              saveTimeoutRef.current = null;
            }
            try {
              await performAutosaveRef.current({ flush: true });
            } catch (err) {
              console.error('[AppState Background] Error guardando nota pendiente:', err);
            }
          }

          // 2. Ejecutar backup automático en segundo plano ya con los últimos cambios persistidos
          await handleBackgroundBackup();
        };

        if (isAuthenticatedRef.current && !suppressAutoLockRef.current) {
          backgroundedAtRef.current = Date.now();
        }
        onBackground();
      } else if (nextAppState === 'active') {
        if (
          isAuthenticatedRef.current &&
          backgroundedAtRef.current !== null &&
          !suppressAutoLockRef.current &&
          Date.now() - backgroundedAtRef.current >= AUTO_LOCK_TIMEOUT_MS
        ) {
          closeCreateModalRef.current();
          encryption.clearSessionKey();
          setIsAuthenticated(false);
        }
        backgroundedAtRef.current = null;
      }
    });

    return () => {
      subscription.remove();
    };
  }, []);

  const restoreScrollPosition = (mode: 'read' | 'edit') => {
    const targetY = editorScrollYRef.current;
    if (targetY <= 0) return;
    setTimeout(() => {
      const ref = mode === 'edit' ? editScrollViewRef.current : readScrollViewRef.current;
      ref?.scrollTo({ y: targetY, animated: false });
    }, 60);
  };

  // Sync scroll position when switching between Read Mode and Edit Mode
  useEffect(() => {
    if (!showCreateModal) return;
    restoreScrollPosition(isEditingNote ? 'edit' : 'read');
  }, [isEditingNote, showCreateModal]);
  useEffect(() => {
    if (!showCreateModal || !newNoteSecure || isEditingNote || !newNoteContent) return;
    const matches = newNoteContent.match(/!\[.*?\]\((file:\/\/.*?\.enc)\)/g);
    if (!matches || matches.length === 0) return;

    let cancelled = false;
    const resolveSecureImages = async () => {
      const updates: Record<string, string> = {};
      for (const match of matches) {
        const urlMatch = match.match(/\((file:\/\/.*?\.enc)\)/);
        const encUri = urlMatch?.[1];
        if (encUri && !decryptedEditorImages[encUri]) {
          try {
            const tempPath = await decryptFile(encUri);
            if (!cancelled) {
              updates[encUri] = tempPath;
            }
          } catch (e) {
            console.error('[Editor] Failed to decrypt embedded image:', e);
          }
        }
      }
      if (!cancelled && Object.keys(updates).length > 0) {
        setDecryptedEditorImages(prev => ({ ...prev, ...updates }));
      }
    };
    resolveSecureImages();
    return () => {
      cancelled = true;
    };
  }, [showCreateModal, newNoteSecure, isEditingNote, newNoteContent]);

  // Filtration & Sorting
  const filteredNotes = notes.filter(note => {
    if (filter === 'marked' && !note.isMarked) return false;
    if (filter === 'secure' && !note.isSecure) return false;
    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase();
      const titleMatch = note.title?.toLowerCase().includes(query);
      // Zero-Knowledge: jamás buscar dentro del ciphertext Base64 de notas seguras
      const contentMatch = !note.isSecure && note.content?.toLowerCase().includes(query);
      return titleMatch || contentMatch;
    }
    return true;
  });

  const sortedNotes = [...filteredNotes].sort((a, b) => {
    if (a.isMarked && !b.isMarked) return -1;
    if (!a.isMarked && b.isMarked) return 1;
    return 0;
  });

  const handlePickBackground = async () => {
    suppressAutoLockRef.current = true;
    try {
      console.log('Solicitando permisos de biblioteca de medios...');
      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert(
          'Permiso Denegado',
          'Necesitamos acceso a tu galería para poder cambiar el fondo de pantalla.'
        );
        return;
      }

      console.log('Abriendo selector de imágenes...');
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [9, 16],
        quality: 0.9,
      });

      console.log('Resultado del selector:', JSON.stringify(result));

      if (result.canceled) {
        console.log('El usuario canceló la selección o la edición.');
        Alert.alert('Selección cancelada', 'No se seleccionó ninguna imagen o se canceló el recorte.');
        return;
      }

      if (result.assets && result.assets[0] && result.assets[0].uri) {
        const uri = result.assets[0].uri;
        console.log('URI seleccionada:', uri);
        await setCustomBackground(uri);
        console.log('Fondo actualizado con éxito.');
        Alert.alert('Éxito', 'Fondo de pantalla aplicado correctamente.');
      } else {
        console.log('No se encontraron assets en el resultado.');
        Alert.alert('Error', 'No se pudo obtener la imagen seleccionada.');
      }
    } catch (e: any) {
      console.error('Error selecting image:', e);
      Alert.alert('Error', `Hubo un problema al seleccionar la imagen: ${e.message || e}`);
    } finally {
      suppressAutoLockRef.current = false;
    }
  };

  const handleRemoveBackground = async () => {
    await setCustomBackground(null);
  };


  const handleDashboardAiSubmit = async () => {
    if (!aiPrompt.trim()) return;
    setIsAiLoading(true);
    
    try {
      const { getSecureCredential } = require('./src/notes/encryption');
      const validProviders: AIProvider[] = ['gemini', 'groq', 'openrouter', 'openai'];
      const rawProvider = await getSecureCredential('app_ai_provider');
      const storedProvider: AIProvider = validProviders.includes(rawProvider as any) ? (rawProvider as AIProvider) : 'gemini';
      const storedKey = await getSecureCredential(`app_ai_key_${storedProvider}`);
      const storedModel = await getSecureCredential(`app_ai_model_${storedProvider}`);
      
      if (!storedKey || storedKey.trim() === '' || storedKey === 'null' || storedKey === 'undefined') {
        Alert.alert('Configuración IA', 'Debes configurar tu API Key de IA primero en el menú hamburguesa.');
        setAiConfigModal(true);
        setIsAiLoading(false);
        return;
      }

      const systemInstruction = 'Eres un asistente estricto para crear notas. Reglas: 1) Si el usuario dicta un título (ej: "el título es..."), úsalo EXACTAMENTE en el campo title. 2) Escribe el contenido pedido al pie de la letra sin agregados conversacionales. 3) Usa formato Markdown en el contenido: si es una lista (ej: compras), usa viñetas (- elemento); usa negrita (**texto**) para resaltar partes importantes o subtítulos. 4) Responde ÚNICAMENTE con un JSON válido: {"title": "Título aquí", "content": "Contenido aquí"}. NO devuelvas texto fuera del JSON.';
      const finalPrompt = `${systemInstruction}\n\nInstrucción del usuario: ${aiPrompt}`;
      const res = await AIService.ask(finalPrompt, storedKey, storedProvider, storedModel);
      
      if (res.error) {
        Alert.alert('Error IA', res.error);
      } else if (res.text) {
        let titleText = 'Nota de IA';
        let contentText = res.text;

        const parsed = extractJsonFromResponse(res.text);
        if (parsed && (parsed.title || parsed.content)) {
          if (parsed.title) titleText = parsed.title;
          if (parsed.content) contentText = parsed.content;
        } else {
          titleText = aiPrompt.substring(0, 30).trim() || 'Nota de IA';
        }

        // 1. Crear la nota en base de datos
        let newNoteId: string | null = null;
        
        await database.write(async () => {
          const newNote = await database.get<NoteModel>('notes').create((note: any) => {
            note.title = titleText;
            note.content = contentText;
            note.isSecure = false;
            note.color = 'default';
            note.illustration = 'none';
            note.isMarked = false;
          });
          newNoteId = newNote.id;
        });

        // 2. Limpiar el prompt de IA y cerrar el modal de IA del dashboard
        setAiPrompt('');
        setShowDashboardAiModal(false);

        // 3. Abrir la nota creada en el editor principal (Modo Lectura para renderizar Markdown limpio)
        if (newNoteId) {
          setTimeout(() => {
            originalAudioUriRef.current = null;
            loadedContentSnapshotRef.current = contentText;
            editorScrollYRef.current = 0;
            playbackDidFinishRef.current = false;
            currentSelectionRef.current = { start: contentText.length, end: contentText.length };
            resetDirtyState();
            setDecryptedEditorImages({});
            noteStateRef.current = {
              title: titleText,
              content: contentText,
              isSecure: false,
              color: 'default',
              illustration: 'none',
              audioUri: null,
              editingNoteId: newNoteId,
              showCreateModal: true,
              reminderAt: null,
              calendarEventId: null,
            };
            setEditingNoteId(newNoteId);
            setNewNoteTitle(titleText);
            setNewNoteContent(contentText);
            setNewNoteSecure(false);
            setNewNoteColor('default');
            setNewNoteIllustration('none');
            setNewNoteReminderAt(null);
            setNewNoteCalendarEventId(null);
            setRecordedAudioUri(null);
            setIsEditingNote(false);
            setShowCreateModal(true);
          }, Platform.OS === 'ios' ? 400 : 200);
        }
      }
    } catch (e: any) {
      console.log('Error AI Dashboard', e);
      Alert.alert('Error', 'Hubo un error de red al contactar al servidor de IA.');
    }
    setIsAiLoading(false);
  };

  const startAiRecording = async () => {
    try {
      const { getSecureCredential } = require('./src/notes/encryption');
      const validProviders: AIProvider[] = ['gemini', 'groq', 'openrouter', 'openai'];
      const rawProvider = await getSecureCredential('app_ai_provider');
      const storedProvider: AIProvider = validProviders.includes(rawProvider as any) ? (rawProvider as AIProvider) : 'gemini';
      const storedKey = await getSecureCredential(`app_ai_key_${storedProvider}`);
      if (!storedKey || storedKey.trim() === '' || storedKey === 'null' || storedKey === 'undefined') {
        Alert.alert('Configuración IA', 'Debes configurar tu API Key de IA primero.');
        setAiConfigModal(true);
        return;
      }

      const permission = await Audio.requestPermissionsAsync();
      if (permission.status !== 'granted') {
        Alert.alert('Permiso denegado', 'Se necesita acceso al micrófono para grabar audios.');
        return;
      }

      await Audio.setAudioModeAsync({
        allowsRecordingIOS: true,
        playsInSilentModeIOS: true,
      });

      const newRecording = new Audio.Recording();
      await newRecording.prepareToRecordAsync({
        android: {
          extension: '.m4a',
          outputFormat: 2, // MPEG_4
          audioEncoder: 3, // AAC
          sampleRate: 44100,
          numberOfChannels: 2,
          bitRate: 128000,
        },
        ios: {
          extension: '.m4a',
          audioQuality: 127,
          sampleRate: 44100,
          numberOfChannels: 2,
          bitRate: 128000,
          linearPCMBitDepth: 16,
          linearPCMIsBigEndian: false,
          linearPCMIsFloat: false,
        },
        web: {},
      });
      await newRecording.startAsync();
      aiRecordingRef.current = newRecording;
      setAiRecording(newRecording);
      setIsAiRecording(true);
    } catch (err) {
      console.error('Failed to start AI recording', err);
      Alert.alert('Error', 'No se pudo iniciar la grabación de audio.');
    }
  };

  const stopAiRecording = async () => {
    let tempUri: string | null = null;
    try {
      const activeAiRec = aiRecordingRef.current || aiRecording;
      if (!activeAiRec) return;
      setIsAiRecording(false);
      setIsAiLoading(true);
      aiRecordingRef.current = null;
      setAiRecording(null);

      await activeAiRec.stopAndUnloadAsync();
      const uri = activeAiRec.getURI();
      tempUri = uri;

      try {
        await Audio.setAudioModeAsync({
          allowsRecordingIOS: false,
          playsInSilentModeIOS: true,
        });
      } catch (e) {}

      if (uri) {
        const { getSecureCredential } = require('./src/notes/encryption');
        const validProviders: AIProvider[] = ['gemini', 'groq', 'openrouter', 'openai'];
        const rawProvider = await getSecureCredential('app_ai_provider');
        const storedProvider: AIProvider = validProviders.includes(rawProvider as any) ? (rawProvider as AIProvider) : 'gemini';
        const storedKey = await getSecureCredential(`app_ai_key_${storedProvider}`);
        const storedModel = await getSecureCredential(`app_ai_model_${storedProvider}`);

        if (!storedKey || storedKey.trim() === '' || storedKey === 'null' || storedKey === 'undefined') {
          Alert.alert('Configuración IA', 'Debes configurar tu API Key de IA primero.');
          setAiConfigModal(true);
          return;
        }

        const res = await AIService.transcribe(uri, storedKey, storedProvider, storedModel || undefined);
        if (res.error) {
          Alert.alert('Error de Transcripción', res.error);
        } else if (res.text) {
          setAiPrompt(res.text);
        }
      }
    } catch (err) {
      console.error('Failed to stop AI recording', err);
      Alert.alert('Error', 'No se pudo procesar el dictado de voz.');
    } finally {
      if (tempUri && (tempUri.startsWith('file://') || tempUri.startsWith('/'))) {
        FileSystem.deleteAsync(tempUri, { idempotent: true }).catch(() => {});
      }
      setIsAiLoading(false);
    }
  };

  const handleInsertImage = async () => {
    suppressAutoLockRef.current = true;
    try {
      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert(
          'Permiso Denegado',
          'Necesitamos acceso a tu galería para poder insertar imágenes.'
        );
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: false,
        quality: 0.9,
      });

      if (result.canceled) return;

      if (result.assets && result.assets[0] && result.assets[0].uri) {
        const selectedUri = result.assets[0].uri;
        let finalUri = selectedUri;

        const isWebOrInlineUri =
          Platform.OS === 'web' ||
          !FileSystem.documentDirectory ||
          selectedUri.startsWith('data:') ||
          selectedUri.startsWith('blob:');

        if (!isWebOrInlineUri) {
          const cleanPath = selectedUri.split('?')[0].split('#')[0];
          const rawExt = cleanPath.includes('.') ? cleanPath.split('.').pop()?.toLowerCase() : '';
          const extension = rawExt && /^(jpg|jpeg|png|webp|gif|heic)$/.test(rawExt) ? rawExt : 'jpg';
          const localFileName = `image_${Date.now()}.${extension}`;
          const localUri = FileSystem.documentDirectory + localFileName;

          await FileSystem.copyAsync({
            from: selectedUri,
            to: localUri,
          });
          finalUri = localUri;
        }

        const markdownTag = `\n![Imagen](${finalUri})\n`;
        const text = noteStateRef.current.content ?? newNoteContent;
        const rawStart = currentSelectionRef.current.start ?? text.length;
        const rawEnd = currentSelectionRef.current.end ?? rawStart;
        const start = Math.max(0, Math.min(rawStart, text.length));
        const end = Math.max(start, Math.min(rawEnd, text.length));

        const before = text.substring(0, start);
        const after = text.substring(end);
        const newContent = before + markdownTag + after;
        const nextCursor = start + markdownTag.length;
        currentSelectionRef.current = { start: nextCursor, end: nextCursor };

        handleContentChange(newContent);
      }
    } catch (e) {
      console.error('[ImagePicker] Error al insertar imagen:', e);
      Alert.alert('Error', 'No se pudo cargar la imagen.');
    } finally {
      suppressAutoLockRef.current = false;
    }
  };

  const hexToRgba = (hex: string, alpha: number): string => {
    let cleanHex = hex.replace('#', '');
    if (cleanHex.length === 3) {
      cleanHex = cleanHex.split('').map(char => char + char).join('');
    }
    try {
      const num = parseInt(cleanHex, 16);
      const r = (num >> 16) & 255;
      const g = (num >> 8) & 255;
      const b = num & 255;
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    } catch (e) {
      return hex;
    }
  };

  // Views
  if (!isAuthenticated) {
    return (
      <>
        <StatusBar style={isDark ? 'light' : 'dark'} backgroundColor={COLORS.bunkerBg} />
        <LoginScreen onLoginSuccess={handleLoginSuccess} />
      </>
    );
  }

  const content = (
    <>
      <View style={{ flexDirection: 'row', flex: 1, backgroundColor: customBackground ? 'transparent' : COLORS.bunkerBg }}>
      {/* Sidebar (Tablet/Desktop) */}
      {width >= 768 && (
        <View style={{
          width: 260,
          backgroundColor: COLORS.surface,
          borderRightWidth: 1,
          borderColor: COLORS.border,
          paddingTop: Platform.OS === 'android' ? 40 : 20,
          paddingHorizontal: 16,
          justifyContent: 'space-between',
          paddingBottom: 24,
        }}>
          <View>
            {/* Logo / Brand */}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 30, paddingHorizontal: 4 }}>
              <Text style={{ fontSize: 24 }}>🛡️</Text>
              <Text style={{ fontSize: 18, fontWeight: 'bold', color: COLORS.bunkerDark, fontFamily: COLORS.fontFamily }}>Bunker Notas</Text>
            </View>

            {/* Filters */}
            <Text style={{ fontSize: 11, fontWeight: '700', color: COLORS.bunkerGray, marginBottom: 8, textTransform: 'uppercase', letterSpacing: 1, paddingHorizontal: 4, fontFamily: COLORS.fontFamily }}>Filtros</Text>
            {(['all', 'marked', 'secure'] as FilterType[]).map((f) => (
              <TouchableOpacity
                key={f}
                style={{
                  paddingVertical: 10,
                  paddingHorizontal: 12,
                  borderRadius: 8,
                  backgroundColor: filter === f ? COLORS.bunkerBg : 'transparent',
                  flexDirection: 'row',
                  alignItems: 'center',
                  marginBottom: 4
                }}
                onPress={() => setFilter(f)}
              >
                <MaterialIcons
                  name={f === 'all' ? 'description' : f === 'marked' ? 'star' : 'lock'}
                  size={20}
                  color={filter === f ? COLORS.bunkerAccent : COLORS.bunkerDark}
                  style={{ marginRight: 12 }}
                />
                <Text style={{
                  color: filter === f ? COLORS.bunkerAccent : COLORS.bunkerDark,
                  fontWeight: filter === f ? '700' : '500',
                  fontSize: 14,
                  fontFamily: COLORS.fontFamily
                }}>
                  {f === 'all' ? 'Todas' : f === 'marked' ? 'Marcadas' : 'Seguras'}
                </Text>
              </TouchableOpacity>
            ))}

            <View style={{ height: 1, backgroundColor: COLORS.border, marginVertical: 20 }} />

            {/* Themes Section */}
            <Text style={{ fontSize: 11, fontWeight: '700', color: COLORS.bunkerGray, marginBottom: 8, textTransform: 'uppercase', letterSpacing: 1, paddingHorizontal: 4, fontFamily: COLORS.fontFamily }}>Temas</Text>
            <View style={{ gap: 4 }}>
              {(['classic', 'classic_dark', 'emerald', 'light', 'dark'] as ThemeType[]).map((t) => (
                <TouchableOpacity
                  key={t}
                  style={{
                    paddingVertical: 8,
                    paddingHorizontal: 12,
                    borderRadius: 8,
                    backgroundColor: theme === t ? COLORS.bunkerBg : 'transparent',
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between'
                  }}
                  onPress={() => setTheme(t)}
                >
                  <Text style={{
                    color: theme === t ? COLORS.bunkerAccent : COLORS.bunkerDark,
                    fontSize: 13,
                    fontWeight: theme === t ? '600' : '400',
                    textTransform: 'capitalize',
                    fontFamily: COLORS.fontFamily
                  }}>
                    {t}
                  </Text>
                  {theme === t && <MaterialIcons name="check" size={14} color={COLORS.bunkerAccent} />}
                </TouchableOpacity>
              ))}
            </View>
          </View>

          {/* Sidebar Footer (Background Controls) */}
          <View>
            <View style={{ height: 1, backgroundColor: COLORS.border, marginBottom: 16 }} />
            <TouchableOpacity
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                paddingVertical: 10,
                paddingHorizontal: 12,
                borderRadius: 8,
                gap: 10,
                backgroundColor: COLORS.bunkerBg,
                borderWidth: 1,
                borderColor: COLORS.border,
                justifyContent: 'center',
                marginBottom: 8
              }}
              onPress={handlePickBackground}
            >
              <MaterialIcons name="image" size={18} color={COLORS.bunkerDark} />
              <Text style={{ color: COLORS.bunkerDark, fontSize: 13, fontWeight: '600', fontFamily: COLORS.fontFamily }}>Subir Fondo</Text>
            </TouchableOpacity>

            {customBackground && (
              <TouchableOpacity
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  paddingVertical: 10,
                  paddingHorizontal: 12,
                  borderRadius: 8,
                  gap: 10,
                  backgroundColor: COLORS.secureBg,
                  borderWidth: 1,
                  borderColor: COLORS.border,
                  justifyContent: 'center',
                  marginBottom: 8,
                }}
                onPress={handleRemoveBackground}
              >
                <MaterialIcons name="no-photography" size={18} color={COLORS.bunkerAccent} />
                <Text style={{ color: COLORS.bunkerAccent, fontSize: 13, fontWeight: '600', fontFamily: COLORS.fontFamily }}>Quitar Fondo</Text>
              </TouchableOpacity>
            )}

            <TouchableOpacity
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                paddingVertical: 10,
                paddingHorizontal: 12,
                borderRadius: 8,
                gap: 10,
                backgroundColor: COLORS.bunkerBg,
                borderWidth: 1,
                borderColor: COLORS.border,
                justifyContent: 'center',
              }}
              onPress={handleBackupAction}
            >
              <MaterialIcons name="backup" size={18} color={COLORS.bunkerDark} />
              <Text style={{ color: COLORS.bunkerDark, fontSize: 13, fontWeight: '600', fontFamily: COLORS.fontFamily }}>Respaldar</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      <SafeAreaView style={[styles.feedContainer, { flex: 1, backgroundColor: customBackground ? 'transparent' : COLORS.bunkerBg }]}>
        {/* Header */}
        <View style={[styles.header, { backgroundColor: customBackground ? 'transparent' : COLORS.surface, borderBottomColor: customBackground ? 'transparent' : COLORS.border, paddingBottom: 10, paddingTop: Platform.OS === 'android' ? 48 : 24, marginTop: '10%' }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            {/* Logo de Bunker Notas (Contenedor con clipping para quitar bordes negros) */}
            <View style={{
              width: 40,
              height: 40,
              borderRadius: 20,
              overflow: 'hidden',
              justifyContent: 'center',
              alignItems: 'center',
              backgroundColor: 'transparent',
            }}>
              <Image 
                source={require('./assets/icon.png')} 
                style={{ 
                  width: 40, 
                  height: 40,
                  transform: [{ scale: 1.25 }]
                }} 
                resizeMode="cover"
              />
            </View>

            {/* Barra de Búsqueda (Gray Input con Placeholder Animado) */}
            <View style={{
              flex: 1,
              flexDirection: 'row',
              alignItems: 'center',
              backgroundColor: COLORS.bunkerBg,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: COLORS.border,
              paddingHorizontal: 12,
              height: 48,
              position: 'relative',
            }}>
              <MaterialIcons name="search" size={18} color={COLORS.bunkerGray} style={{ marginRight: 6, zIndex: 3 }} />
              <TextInput
                testID="search-notes-input"
                style={{
                  flex: 1,
                  color: COLORS.text,
                  fontSize: 15,
                  fontFamily: COLORS.fontFamily,
                  paddingVertical: 8,
                  zIndex: 2,
                }}
                value={searchQuery}
                onChangeText={setSearchQuery}
                onFocus={() => setIsSearchFocused(true)}
                onBlur={() => setIsSearchFocused(false)}
              />
              
              {/* Placeholder Animado aislado (sin re-renders sobre AppContent) */}
              {!searchQuery && !isSearchFocused && (
                <AnimatedSearchPlaceholder
                  color={COLORS.textMuted}
                  fontFamily={COLORS.fontFamily}
                  active={isAuthenticated && !showCreateModal}
                />
              )}

              {searchQuery.trim().length > 0 && (
                <TouchableOpacity onPress={() => setSearchQuery('')} style={{ zIndex: 3 }}>
                  <MaterialIcons name="cancel" size={16} color={COLORS.bunkerGray} />
                </TouchableOpacity>
              )}
            </View>

            {/* Burger Menu Button (Yellow theme/action group inside) */}
            <TouchableOpacity
              style={{
                width: 40,
                height: 40,
                borderRadius: 20,
                backgroundColor: COLORS.bunkerBg,
                justifyContent: 'center',
                alignItems: 'center',
                borderWidth: 1,
                borderColor: COLORS.border,
              }}
              onPress={() => setShowBurgerMenu(true)}
            >
              <MaterialIcons name="menu" size={22} color={COLORS.bunkerDark} />
            </TouchableOpacity>

            {/* Floating Burger Menu Modal Dropdown */}
            <Modal visible={showBurgerMenu} transparent animationType="fade" onRequestClose={() => setShowBurgerMenu(false)}>
              <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.1)' }} onPress={() => setShowBurgerMenu(false)}>
                <Pressable style={{ 
                  backgroundColor: COLORS.surface, 
                  borderColor: COLORS.border,
                  position: 'absolute',
                  top: Platform.OS === 'ios' ? 100 : 80,
                  right: 16,
                  width: 220,
                  borderRadius: 16,
                  borderWidth: 1,
                  padding: 16,
                  shadowColor: '#000',
                  shadowOffset: { width: 0, height: 4 },
                  shadowOpacity: 0.15,
                  shadowRadius: 8,
                  elevation: 5,
                }}>
                  {/* Note Layout Toggle */}
                  <TouchableOpacity
                    style={{
                      paddingVertical: 10,
                      paddingHorizontal: 8,
                      borderRadius: 8,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 10,
                      backgroundColor: 'transparent',
                      marginBottom: 4
                    }}
                    onPress={() => {
                      const newMode = viewMode === 'list' ? 'grid' : 'list';
                      setViewMode(newMode);
                      AsyncStorage.setItem('@bunker_view_mode', newMode).catch(e => console.log(e));
                      setShowBurgerMenu(false);
                    }}
                  >
                    <MaterialIcons name={viewMode === 'list' ? 'grid-view' : 'view-list'} size={18} color={COLORS.bunkerDark} />
                    <Text style={{ color: COLORS.bunkerDark, fontSize: 13, fontFamily: COLORS.fontFamily, fontWeight: '500' }}>
                      Vista: {viewMode === 'list' ? 'Cuadrícula' : 'Lista'}
                    </Text>
                  </TouchableOpacity>

                  {/* Backup / Import */}
                  <TouchableOpacity
                    style={{
                      paddingVertical: 10,
                      paddingHorizontal: 8,
                      borderRadius: 8,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 10,
                      backgroundColor: 'transparent',
                      marginBottom: 8
                    }}
                    onPress={() => {
                      setShowBurgerMenu(false);
                      handleBackupAction();
                    }}
                  >
                    <MaterialIcons name="backup" size={18} color={COLORS.bunkerDark} />
                    <Text style={{ color: COLORS.bunkerDark, fontSize: 13, fontFamily: COLORS.fontFamily, fontWeight: '500' }}>
                      Copia de seguridad
                    </Text>
                  </TouchableOpacity>

                  {/* AI Config */}
                  <TouchableOpacity
                    style={{
                      paddingVertical: 10,
                      paddingHorizontal: 8,
                      borderRadius: 8,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 10,
                      backgroundColor: 'transparent',
                      marginBottom: 8
                    }}
                    onPress={() => {
                      setShowBurgerMenu(false);
                      setAiConfigModal(true);
                    }}
                  >
                    <MaterialCommunityIcons name="robot-outline" size={18} color={COLORS.bunkerDark} />
                    <Text style={{ color: COLORS.bunkerDark, fontSize: 13, fontFamily: COLORS.fontFamily, fontWeight: '500' }}>
                      Configurar IA
                    </Text>
                  </TouchableOpacity>

                  <View style={{ height: 1, backgroundColor: COLORS.border, marginBottom: 8 }} />

                  {/* Themes section */}
                  <Text style={{ 
                    fontFamily: COLORS.fontFamily,
                    fontSize: 11, 
                    fontWeight: 'bold', 
                    color: COLORS.bunkerGray, 
                    textTransform: 'uppercase',
                    marginBottom: 8,
                    paddingLeft: 8
                  }}>
                    Tema
                  </Text>

                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 4, marginBottom: 8 }}>
                    {(['classic', 'classic_dark', 'emerald', 'light', 'dark'] as ThemeType[]).map((t) => {
                      let leftColor = '#A0AEC0';
                      let rightColor = '#A0AEC0';

                      if (t === 'classic') {
                        leftColor = '#FFFFFF';
                        rightColor = '#E94560';
                      } else if (t === 'classic_dark') {
                        leftColor = '#212529';
                        rightColor = '#E94560';
                      } else if (t === 'emerald') {
                        leftColor = '#FFFFFF';
                        rightColor = '#059669';
                      } else if (t === 'light') {
                        leftColor = '#FFFFFF';
                        rightColor = '#007AFF';
                      } else if (t === 'dark') {
                        leftColor = '#000000';
                        rightColor = '#0A84FF';
                      }

                      const isSelected = theme === t;

                      return (
                        <TouchableOpacity
                          key={t}
                          style={{
                            width: 28,
                            height: 28,
                            borderRadius: 14,
                            borderWidth: 2,
                            borderColor: isSelected ? COLORS.bunkerAccent : (isDark ? '#4A5568' : '#CBD5E0'),
                            justifyContent: 'center',
                            alignItems: 'center',
                            overflow: 'hidden',
                            position: 'relative'
                          }}
                          onPress={() => {
                            setTheme(t);
                            setShowBurgerMenu(false);
                          }}
                        >
                          {/* Two halves split vertically */}
                          <View style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, flexDirection: 'row' }}>
                            <View style={{ flex: 1, backgroundColor: leftColor }} />
                            <View style={{ flex: 1, backgroundColor: rightColor }} />
                          </View>

                          {isSelected && (
                            <MaterialIcons 
                              name="check" 
                              size={14} 
                              color={(t === 'light' || leftColor === '#FFFFFF') ? '#000' : '#fff'} 
                              style={{ zIndex: 1 }} 
                            />
                          )}
                        </TouchableOpacity>
                      );
                    })}
                  </View>

                  <View style={{ height: 1, backgroundColor: COLORS.border, marginVertical: 8 }} />

                  {/* Custom Background Actions */}
                  <TouchableOpacity
                    style={{
                      paddingVertical: 8,
                      paddingHorizontal: 8,
                      borderRadius: 8,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 10,
                    }}
                    onPress={async () => {
                      setShowBurgerMenu(false);
                      await handlePickBackground();
                    }}
                  >
                    <MaterialIcons name="image" size={18} color={COLORS.bunkerDark} />
                    <Text style={{ color: COLORS.bunkerDark, fontSize: 13, fontFamily: COLORS.fontFamily }}>
                      Subir Fondo
                    </Text>
                  </TouchableOpacity>

                  {customBackground && (
                    <TouchableOpacity
                      style={{
                        paddingVertical: 8,
                        paddingHorizontal: 8,
                        borderRadius: 8,
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 10,
                        marginTop: 4
                      }}
                      onPress={async () => {
                        setShowBurgerMenu(false);
                        await handleRemoveBackground();
                      }}
                    >
                      <MaterialIcons name="no-photography" size={18} color={COLORS.bunkerAccent} />
                      <Text style={{ color: COLORS.bunkerAccent, fontSize: 13, fontWeight: '500', fontFamily: COLORS.fontFamily }}>
                        Quitar Fondo
                      </Text>
                    </TouchableOpacity>
                  )}

                </Pressable>
              </Pressable>
            </Modal>

          </View>
        </View>

        {/* Filters (Mobile only) */}
        {width < 768 && (
          <View style={[
            styles.filterContainer, 
            { 
              backgroundColor: customBackground ? 'transparent' : COLORS.surface, 
              borderColor: customBackground ? 'transparent' : COLORS.border,
              borderBottomWidth: 1,
              marginTop: 16,
              paddingVertical: 10,
              justifyContent: 'center',
              alignItems: 'center'
            }
          ]}>
            <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8, paddingHorizontal: 16, width: '100%' }}>
              {(['all', 'marked', 'secure'] as FilterType[]).map((f) => (
                <TouchableOpacity
                  key={f}
                  style={[
                    styles.filterTab,
                    filter === f 
                      ? { backgroundColor: COLORS.bunkerAccent }
                      : { backgroundColor: COLORS.bunkerBg, borderWidth: 1, borderColor: COLORS.border },
                    { flex: 1, maxWidth: 120, alignItems: 'center', paddingHorizontal: 8 }
                  ]}
                  onPress={() => setFilter(f)}
                >
                  <Text style={[
                    styles.filterText,
                    { color: filter === f ? '#fff' : COLORS.bunkerDark },
                  ]}>
                    {f === 'all' ? 'Todas' : f === 'marked' ? 'Marcadas' : 'Seguras'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
        )}

        {/* Notes Feed */}
        <ScrollView style={styles.notesList} showsVerticalScrollIndicator={false} contentContainerStyle={styles.notesContent}>
          {viewMode === 'grid' ? (
            <View style={styles.gridContainer}>
              {sortedNotes.map((note, index) => {
                const feedWidth = width >= 768 ? width - 260 : width;
                const numColumns = feedWidth < 480 ? 2 : feedWidth < 768 ? 3 : feedWidth < 1024 ? 4 : 5;
                const gridItemWidth = (feedWidth - 32 - (numColumns - 1) * 12) / numColumns;
                return (
                  <View 
                    key={note.id} 
                    style={{ 
                      width: gridItemWidth, 
                      marginRight: (index + 1) % numColumns === 0 ? 0 : 12, 
                      marginBottom: 12 
                    }}
                  >
                    <NoteCard
                      note={note as any}
                      onPress={handleNotePress}
                      onLongPress={handleNoteLongPress}
                      onToggleMark={handleToggleMark}
                      onAuthRequired={(_: any, id: string) => handleNotePress(id)}
                      isGridMode
                    />
                  </View>
                );
              })}
            </View>
          ) : (
            sortedNotes.map(note => (
              <NoteCard
                key={note.id}
                note={note as any}
                onPress={handleNotePress}
                onLongPress={handleNoteLongPress}
                onToggleMark={handleToggleMark}
                onAuthRequired={(_: any, id: string) => handleNotePress(id)}
                isGridMode={false}
              />
            ))
          )}
          <View style={styles.bottomSpacer} />
        </ScrollView>

        {/* AI Floating Button (Bottom Left) */}
        {!showDashboardAiModal && !aiConfigModal && (
          <TouchableOpacity
            style={[
              styles.aiFab,
              { 
                backgroundColor: COLORS.bunkerAccent, 
                shadowColor: COLORS.bunkerAccent,
                shadowOpacity: 0.4,
              }
            ]}
            onPress={() => {
              setAiPrompt('');
              setShowDashboardAiModal(true);
            }}
            testID="dashboard-ai-button"
          >
            <MaterialCommunityIcons name="robot" size={26} color="#fff" />
          </TouchableOpacity>
        )}

        {/* FAB */}
        {!showDashboardAiModal && !aiConfigModal && (
          <TouchableOpacity
            style={[styles.fab, { backgroundColor: COLORS.bunkerAccent, shadowColor: COLORS.bunkerAccent }]}
            onPress={() => {
              if (saveTimeoutRef.current) {
                clearTimeout(saveTimeoutRef.current);
                saveTimeoutRef.current = null;
              }
              resetDirtyState();
              originalAudioUriRef.current = null;
              loadedContentSnapshotRef.current = '';
              editorScrollYRef.current = 0;
              playbackDidFinishRef.current = false;
              currentSelectionRef.current = { start: 0, end: 0 };
              isClosingModalRef.current = false;
              setDecryptedEditorImages(prev => {
                Object.values(prev).forEach(uri => {
                  if (uri && uri.includes('temp_')) {
                    FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
                  }
                });
                return {};
              });
              noteStateRef.current = {
                title: '',
                content: '',
                isSecure: false,
                color: 'default',
                illustration: 'none',
                audioUri: null,
                editingNoteId: null,
                showCreateModal: true,
                reminderAt: null,
                calendarEventId: null,
              };
              setNewNoteTitle('');
              setNewNoteContent('');
              setNewNoteSecure(false);
              setNewNoteColor('default');
              setNewNoteIllustration('none');
              setNewNoteReminderAt(null);
              setNewNoteCalendarEventId(null);
              setRecordedAudioUri(null);
              setEditingNoteId(null);
              setIsEditingNote(true);
              setShowCreateModal(true);
            }}
          >
            <Text style={styles.fabText}>+</Text>
          </TouchableOpacity>
        )}
      </SafeAreaView>
    </View>

    {/* CREATE MODAL */}
      <Modal visible={showCreateModal} animationType="slide" transparent={false} presentationStyle="fullScreen" onRequestClose={handleCloseCreateModal} statusBarTranslucent={true}>
        <SafeAreaView style={{ flex: 1, backgroundColor: COLORS.surface }}>
          <KeyboardAvoidingView 
            style={{ flex: 1 }}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          >
            {showCreateModal && (
              <View style={[styles.modalContent, { backgroundColor: COLORS.surface, flex: 1, padding: 0 }]}>
                {/* Header Minimal */}
                <View style={[styles.modalHeader, { paddingHorizontal: 16, paddingTop: 16, marginBottom: 8, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }]}>
                  <TouchableOpacity testID="editor-back-button" onPress={handleCloseCreateModal} style={{ padding: 8 }}>
                    <MaterialIcons name="arrow-back" size={24} color={COLORS.bunkerDark} />
                  </TouchableOpacity>

                  <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
                    {!isEditingNote ? (
                      <TouchableOpacity 
                        style={{ 
                          flexDirection: 'row', 
                          alignItems: 'center', 
                          gap: 6, 
                          backgroundColor: COLORS.bunkerAccent, 
                          paddingHorizontal: 14, 
                          paddingVertical: 7, 
                          borderRadius: 20 
                        }}
                        onPress={() => { 
                          setIsEditingNote(true); 
                          setTimeout(() => contentInputRef.current?.focus(), 100); 
                        }}
                      >
                        <MaterialIcons name="edit" size={16} color="#fff" />
                        <Text style={{ fontFamily: COLORS.fontFamily, color: '#fff', fontSize: 13, fontWeight: '700' }}>Editar</Text>
                      </TouchableOpacity>
                    ) : (
                      <TouchableOpacity 
                        style={{ 
                          flexDirection: 'row', 
                          alignItems: 'center', 
                          gap: 5, 
                          backgroundColor: '#10B981', 
                          paddingHorizontal: 14, 
                          paddingVertical: 7, 
                          borderRadius: 20 
                        }}
                        onPress={() => { 
                          Keyboard.dismiss(); 
                          setIsEditingNote(false);
                          if (saveTimeoutRef.current) {
                            clearTimeout(saveTimeoutRef.current);
                            saveTimeoutRef.current = null;
                          }
                          if (isDirtyRef.current) {
                            performAutosave({ flush: true }).catch(err => {
                              console.error('[Editor Listo] Error al guardar:', err);
                            });
                          }
                        }}
                      >
                        <MaterialIcons name="check" size={18} color="#fff" />
                        <Text style={{ fontFamily: COLORS.fontFamily, color: '#fff', fontSize: 13, fontWeight: '700' }}>Listo</Text>
                      </TouchableOpacity>
                    )}

                    <TouchableOpacity 
                      style={{ 
                        padding: 8, 
                        backgroundColor: newNoteReminderAt ? COLORS.bunkerAccent : 'transparent', 
                        borderRadius: 8,
                      }}
                      onPress={handleReminderPress}
                    >
                      <MaterialIcons name={newNoteReminderAt ? "notifications-active" : "notifications-none"} size={26} color={newNoteReminderAt ? "#fff" : COLORS.bunkerAccent} />
                    </TouchableOpacity>

                    <TouchableOpacity 
                      style={{ 
                        padding: 8, 
                        backgroundColor: newNoteSecure ? COLORS.bunkerAccent : 'transparent', 
                        borderRadius: 8,
                        opacity: (editingNoteId && notes.find(n => n.id === editingNoteId)?.isSecure) ? 0.4 : 1
                      }}
                      onPress={toggleSecureNote}
                      disabled={!!(editingNoteId && notes.find(n => n.id === editingNoteId)?.isSecure)}
                    >
                      <MaterialIcons name={newNoteSecure ? "lock" : "lock-outline"} size={26} color={newNoteSecure ? "#fff" : COLORS.bunkerAccent} />
                    </TouchableOpacity>
                  </View>
                </View>
                {/* PINNED AUDIO PLAYER: Visible at all times on screen */}
                {(isRecording || recordedAudioUri) && (
                  <View style={{ paddingHorizontal: 24, paddingTop: 4, paddingBottom: 6 }}>
                    <View style={[styles.viewerPlayer, { backgroundColor: COLORS.bunkerBg, borderColor: COLORS.border, marginBottom: 0, paddingVertical: 10 }]}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: isRecording ? 0 : 8 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                          {isRecording && <View style={styles.pulsingDot} />}
                          <Text style={[styles.viewerPlayerTitle, { color: COLORS.bunkerDark, marginBottom: 0, fontSize: 14 }]}>
                            {isRecording ? `Grabando audio... ${formatTime(recordingDuration)}` : '🎙️ Nota de voz'}
                          </Text>
                        </View>
                        {isRecording ? (
                          <TouchableOpacity 
                            style={[styles.audioIconBtn, { width: 34, height: 34, borderRadius: 8, backgroundColor: COLORS.bunkerAccent }]} 
                            onPress={stopRecording}
                          >
                            <MaterialIcons name="stop" size={20} color="#fff" />
                          </TouchableOpacity>
                        ) : (
                          <TouchableOpacity 
                            onPress={() => cleanupAudio(true)}
                            style={{ padding: 4 }}
                          >
                            <MaterialIcons name="delete-outline" size={22} color={COLORS.bunkerAccent} />
                          </TouchableOpacity>
                        )}
                      </View>

                      {!isRecording && (
                        <View style={styles.viewerPlayerControls}>
                          <TouchableOpacity 
                            style={[styles.viewerPlayBtn, { backgroundColor: COLORS.bunkerAccent, paddingVertical: 6, paddingHorizontal: 12 }]} 
                            onPress={() => handlePlayAudio(recordedAudioUri!)}
                          >
                            <Text style={styles.viewerPlayBtnText}>
                              {isPlaybackPlaying ? '⏸ Pausa' : '▶ Reproducir'}
                            </Text>
                          </TouchableOpacity>
                          <View style={styles.progressContainer}>
                            <View style={[styles.progressBar, { backgroundColor: COLORS.border }]}>
                              <View 
                                style={[
                                  styles.progressFill, 
                                  { 
                                    backgroundColor: COLORS.bunkerAccent, 
                                    width: playbackDuration > 0 ? `${(playbackPosition / playbackDuration) * 100}%` : '0%' 
                                  }
                                ]} 
                              />
                            </View>
                            <View style={styles.progressLabels}>
                              <Text style={[styles.progressTime, { color: COLORS.bunkerGray }]}>{formatMs(playbackPosition)}</Text>
                              <Text style={[styles.progressTime, { color: COLORS.bunkerGray }]}>{formatMs(playbackDuration)}</Text>
                            </View>
                          </View>
                        </View>
                      )}
                    </View>
                  </View>
                )}

                {!isEditingNote ? (
                  <View style={{ flex: 1 }}>
                    <ScrollView
                      ref={readScrollViewRef}
                      testID="editor-read-scrollview"
                      style={{ flex: 1 }}
                      contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 24, paddingTop: 6, paddingBottom: 24 }}
                      keyboardShouldPersistTaps="handled"
                      overScrollMode="always"
                      showsVerticalScrollIndicator={true}
                      scrollEventThrottle={16}
                      onScroll={(e) => {
                        editorScrollYRef.current = e.nativeEvent.contentOffset.y;
                      }}
                    >
                      <Pressable
                        onPress={() => {
                          setIsEditingNote(true);
                        }}
                        style={{
                          marginBottom: 10,
                          backgroundColor: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.03)',
                          paddingHorizontal: 16,
                          paddingVertical: 10,
                          borderRadius: 12,
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: COLORS.fontFamily,
                            fontSize: 20,
                            fontWeight: 'bold',
                            color: newNoteTitle ? COLORS.bunkerDark : COLORS.textMuted,
                          }}
                        >
                          {newNoteTitle || 'Sin título'}
                        </Text>
                      </Pressable>

                      <Pressable
                        style={{
                          flex: 1,
                          minHeight: Math.max(280, height * 0.5),
                          backgroundColor: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.03)',
                          borderRadius: 12,
                          padding: 16,
                          paddingBottom: 28,
                        }}
                        onPress={() => {
                          setIsEditingNote(true);
                          setTimeout(() => contentInputRef.current?.focus(), 100);
                        }}
                      >
                        <MarkdownRenderer
                          content={newNoteContent}
                          placeholder='Toca aquí o en "Editar" para escribir...'
                          colors={{
                            text: COLORS.bunkerDark,
                            textMuted: COLORS.textMuted,
                            accent: COLORS.bunkerAccent,
                            surface: COLORS.surface,
                            codeBg: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)',
                            border: COLORS.border,
                            fontFamily: COLORS.fontFamily,
                          }}
                          resolvedImages={decryptedEditorImages}
                        />
                      </Pressable>
                    </ScrollView>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingTop: 6, paddingBottom: 4 }}>
                      <MaterialIcons name="touch-app" size={14} color={COLORS.textMuted} />
                      <Text style={{ fontFamily: COLORS.fontFamily, fontSize: 12, color: COLORS.textMuted, fontWeight: '500' }}>
                        Modo lectura • Tocá para editar
                      </Text>
                    </View>
                  </View>
                ) : (
                  <ScrollView
                    ref={editScrollViewRef}
                    testID="editor-edit-scrollview"
                    style={{ flex: 1 }}
                    contentContainerStyle={{
                      flexGrow: 1,
                      paddingHorizontal: 24,
                      paddingTop: 6,
                      paddingBottom: isKeyboardVisible ? 120 : 160,
                    }}
                    keyboardShouldPersistTaps="handled"
                    overScrollMode="always"
                    showsVerticalScrollIndicator={true}
                    scrollEventThrottle={16}
                    onScroll={(e) => {
                      editorScrollYRef.current = e.nativeEvent.contentOffset.y;
                    }}
                  >
                    <TextInput
                      style={[{
                        fontFamily: COLORS.fontFamily,
                        fontSize: 20,
                        fontWeight: 'bold',
                        marginBottom: 10,
                        backgroundColor: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.03)',
                        paddingHorizontal: 16,
                        paddingVertical: 10,
                        borderRadius: 12,
                        borderWidth: 0,
                        color: COLORS.bunkerDark,
                      }]}
                      placeholder="Título"
                      placeholderTextColor={COLORS.textMuted}
                      scrollEnabled={false}
                      returnKeyType="next"
                      onSubmitEditing={() => contentInputRef.current?.focus()}
                      value={newNoteTitle}
                      onChangeText={handleTitleChange}
                      onFocus={handleInputFocus}
                      onBlur={() => setIsKeyboardVisible(false)}
                    />

                    <TextInput
                      ref={contentInputRef}
                      style={[{
                        fontFamily: COLORS.fontFamily,
                        fontSize: 16,
                        lineHeight: 24,
                        backgroundColor: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.03)',
                        borderRadius: 12,
                        padding: 16,
                        paddingBottom: 40,
                        color: COLORS.bunkerDark,
                        textAlignVertical: 'top',
                        ...(Platform.OS === 'web'
                          ? { flex: 1, minHeight: 320 }
                          : { minHeight: Math.max(320, height * 0.55) }),
                      }]}
                      placeholder="Nota"
                      placeholderTextColor={COLORS.textMuted}
                      multiline={true}
                      scrollEnabled={Platform.OS === 'web'}
                      disableFullscreenUI={true}
                      value={newNoteContent}
                      onChangeText={handleContentChange}
                      onSelectionChange={(e) => {
                        currentSelectionRef.current = e.nativeEvent.selection;
                      }}
                      onFocus={handleInputFocus}
                      onBlur={() => setIsKeyboardVisible(false)}
                    />
                  </ScrollView>
                )}

                {/* Expandable Toolbars (Above Bottom Action Bar) */}
                {activeToolbar === 'format' && (
                  <View style={{ paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.bunkerBg }}>
                    <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={{ alignItems: 'center', gap: 12 }}>
                      <Text style={{ fontFamily: COLORS.fontFamily, fontSize: 12, color: COLORS.textMuted, marginRight: -4 }}>Formato:</Text>
                      
                      <TouchableOpacity style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.border }} onPress={() => insertMarkdown('bold')}>
                        <Text style={{ fontFamily: COLORS.fontFamily, fontWeight: 'bold', color: COLORS.bunkerDark, fontSize: 14 }}>B</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.border }} onPress={() => insertMarkdown('italic')}>
                        <Text style={{ fontFamily: COLORS.fontFamily, fontStyle: 'italic', color: COLORS.bunkerDark, fontSize: 14 }}>I</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.border }} onPress={() => insertMarkdown('underline')}>
                        <Text style={{ fontFamily: COLORS.fontFamily, textDecorationLine: 'underline', color: COLORS.bunkerDark, fontSize: 14 }}>U</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.border }} onPress={() => insertMarkdown('list')}>
                        <Text style={{ fontFamily: COLORS.fontFamily, color: COLORS.bunkerDark, fontSize: 14 }}>• Lista</Text>
                      </TouchableOpacity>
                    </ScrollView>
                  </View>
                )}

                {activeToolbar === 'color' && (
                  <View style={{ paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.bunkerBg }}>
                    <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={{ alignItems: 'center', gap: 12 }}>
                      <Text style={{ fontFamily: COLORS.fontFamily, fontSize: 12, color: COLORS.textMuted, marginRight: -4 }}>Color:</Text>
                      {Object.keys(NOTE_COLORS).map((colorKey) => {
                        const c = NOTE_COLORS[colorKey];
                        const isSelected = newNoteColor === colorKey;
                        const circleColor = colorKey === 'default' ? (isDark ? '#2D3748' : '#EDF2F7') : (isDark ? c.dark : c.light);
                        return (
                          <TouchableOpacity key={colorKey} onPress={() => handleColorChange(colorKey)} style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: circleColor, borderWidth: isSelected ? 2 : 1, borderColor: isSelected ? COLORS.bunkerAccent : (isDark ? '#4A5568' : '#CBD5E0'), justifyContent: 'center', alignItems: 'center' }}>
                            {isSelected && <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: COLORS.bunkerAccent }} />}
                          </TouchableOpacity>
                        );
                      })}
                    </ScrollView>
                  </View>
                )}

                {activeToolbar === 'doodle' && (
                  <View style={{ paddingHorizontal: 16, paddingVertical: 16, borderTopLeftRadius: 24, borderTopRightRadius: 24, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.bunkerBg, shadowColor: '#000', shadowOffset: { width: 0, height: -4 }, shadowOpacity: 0.1, shadowRadius: 12, elevation: 10 }}>
                    <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={{ alignItems: 'center', gap: 12 }}>
                      <Text style={{ fontFamily: COLORS.fontFamily, fontSize: 12, color: COLORS.textMuted, marginRight: -4 }}>Doodle:</Text>
                      {Object.keys(NOTE_ILLUSTRATIONS).map((illusKey) => {
                        const emoji = NOTE_ILLUSTRATIONS[illusKey];
                        const isSelected = newNoteIllustration === illusKey;
                        return (
                          <TouchableOpacity key={illusKey} onPress={() => handleIllustrationChange(illusKey)} style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 16, backgroundColor: isSelected ? COLORS.bunkerAccent : COLORS.surface, borderWidth: 1, borderColor: isSelected ? 'transparent' : COLORS.border }}>
                            <Text style={{ fontSize: 20 }}>{illusKey === 'none' ? '🚫' : emoji}</Text>
                          </TouchableOpacity>
                        );
                      })}
                    </ScrollView>
                  </View>
                )}

                {/* Bottom Action Bar */}
                <View style={{ paddingHorizontal: 16, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: COLORS.surface, borderTopWidth: 1, borderColor: COLORS.border }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                    <TouchableOpacity 
                      style={{ padding: 8, marginBottom: 5, backgroundColor: activeToolbar === 'format' ? COLORS.bunkerAccent : 'transparent', borderRadius: 8 }}
                      onPress={() => {
                        if (!isEditingNote) setIsEditingNote(true);
                        setActiveToolbar(activeToolbar === 'format' ? null : 'format');
                      }}
                    >
                      <MaterialIcons name="text-format" size={26} color={activeToolbar === 'format' ? "#fff" : COLORS.bunkerAccent} />
                    </TouchableOpacity>

                    <TouchableOpacity 
                      style={{ padding: 8, marginLeft: 8, marginBottom: 5, backgroundColor: activeToolbar === 'color' ? COLORS.bunkerAccent : 'transparent', borderRadius: 8 }}
                      onPress={() => setActiveToolbar(activeToolbar === 'color' ? null : 'color')}
                    >
                      <MaterialIcons name="color-lens" size={26} color={activeToolbar === 'color' ? "#fff" : COLORS.bunkerAccent} />
                    </TouchableOpacity>

                    <TouchableOpacity 
                      style={{ padding: 8, marginLeft: 8, marginBottom: 5, backgroundColor: activeToolbar === 'doodle' ? COLORS.bunkerAccent : 'transparent', borderRadius: 8 }}
                      onPress={() => setActiveToolbar(activeToolbar === 'doodle' ? null : 'doodle')}
                    >
                      <MaterialIcons name="emoji-emotions" size={26} color={activeToolbar === 'doodle' ? "#fff" : COLORS.bunkerAccent} />
                    </TouchableOpacity>

                    <TouchableOpacity 
                      style={{ padding: 8, marginLeft: 8, marginBottom: 5, backgroundColor: isRecording ? COLORS.bunkerAccent : 'transparent', borderRadius: 8 }}
                      onPress={isRecording ? stopRecording : startRecording}
                    >
                      <MaterialIcons name={isRecording ? "stop" : (recordedAudioUri ? "mic" : "mic-none")} size={26} color={isRecording ? "#fff" : COLORS.bunkerAccent} />
                    </TouchableOpacity>
                  </View>

                  <TouchableOpacity 
                    testID="editor-insert-image-button"
                    style={{ padding: 8, marginBottom: 5, borderRadius: 8 }}
                    onPress={() => {
                      if (!isEditingNote) setIsEditingNote(true);
                      handleInsertImage();
                    }}
                  >
                    <MaterialIcons name="photo-library" size={26} color={COLORS.bunkerAccent} />
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </KeyboardAvoidingView>
        </SafeAreaView>
      </Modal>

      {/* GLOBAL REMINDER PICKER (Modal Responsive + Input Libre de 2 Dígitos) */}
      {showDatePicker && (
        <Modal transparent visible={showDatePicker} animationType="fade" onRequestClose={() => setShowDatePicker(false)}>
          <KeyboardAvoidingView
            style={{ flex: 1 }}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          >
            <Pressable 
              style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center', padding: 16, zIndex: 99999 }} 
              onPress={() => setShowDatePicker(false)}
            >
              <Pressable 
                style={{ 
                  backgroundColor: COLORS.cardBg, 
                  borderRadius: 20, 
                  padding: 20, 
                  width: '100%', 
                  maxWidth: 440, 
                  maxHeight: '90%',
                  borderWidth: 1, 
                  borderColor: COLORS.border, 
                  shadowColor: '#000', 
                  shadowOffset: { width: 0, height: 6 }, 
                  shadowOpacity: 0.15, 
                  shadowRadius: 16, 
                  elevation: 10 
                }} 
                onPress={(e) => e.stopPropagation()}
              >
                <ScrollView 
                  keyboardShouldPersistTaps="handled" 
                  showsVerticalScrollIndicator={false}
                  contentContainerStyle={{ paddingBottom: 4 }}
                >
                  <Text style={{ fontFamily: COLORS.fontFamily, color: COLORS.text, fontSize: 18, fontWeight: 'bold', marginBottom: 12 }}>
                    {(newNoteReminderAt && newNoteReminderAt > Date.now()) ? '⏰ Modificar Recordatorio' : '⏰ Programar Recordatorio'}
                  </Text>

                  {/* PASO 1: SELECCIÓN DE FECHA */}
                  <Text style={{ fontFamily: COLORS.fontFamily, color: COLORS.bunkerAccent, fontSize: 11, fontWeight: 'bold', textTransform: 'uppercase', marginBottom: 6, letterSpacing: 0.5 }}>1. Elegir Fecha</Text>

                  <View style={{ flexDirection: 'row', gap: 8, marginBottom: 8 }}>
                    <TouchableOpacity
                      style={{
                        paddingVertical: 7,
                        paddingHorizontal: 14,
                        borderRadius: 8,
                        backgroundColor: (() => {
                          const now = new Date();
                          return reminderSelectedDate.getDate() === now.getDate() && reminderSelectedDate.getMonth() === now.getMonth() && reminderSelectedDate.getFullYear() === now.getFullYear() ? COLORS.bunkerAccent : (isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)');
                        })(),
                        borderWidth: 1,
                        borderColor: COLORS.border,
                      }}
                      onPress={() => {
                        const now = new Date();
                        const updated = new Date(reminderSelectedDate);
                        updated.setFullYear(now.getFullYear(), now.getMonth(), now.getDate());
                        updateReminderDateAndText(updated);
                      }}
                    >
                      <Text style={{ fontFamily: COLORS.fontFamily, color: (() => {
                        const now = new Date();
                        return reminderSelectedDate.getDate() === now.getDate() && reminderSelectedDate.getMonth() === now.getMonth() && reminderSelectedDate.getFullYear() === now.getFullYear() ? '#fff' : COLORS.text;
                      })(), fontSize: 13, fontWeight: '600' }}>Hoy</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={{
                        paddingVertical: 7,
                        paddingHorizontal: 14,
                        borderRadius: 8,
                        backgroundColor: (() => {
                          const tom = new Date();
                          tom.setDate(tom.getDate() + 1);
                          return reminderSelectedDate.getDate() === tom.getDate() && reminderSelectedDate.getMonth() === tom.getMonth() && reminderSelectedDate.getFullYear() === tom.getFullYear() ? COLORS.bunkerAccent : (isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)');
                        })(),
                        borderWidth: 1,
                        borderColor: COLORS.border,
                      }}
                      onPress={() => {
                        const tom = new Date();
                        tom.setDate(tom.getDate() + 1);
                        const updated = new Date(reminderSelectedDate);
                        updated.setFullYear(tom.getFullYear(), tom.getMonth(), tom.getDate());
                        updateReminderDateAndText(updated);
                      }}
                    >
                      <Text style={{ fontFamily: COLORS.fontFamily, color: (() => {
                        const tom = new Date();
                        tom.setDate(tom.getDate() + 1);
                        return reminderSelectedDate.getDate() === tom.getDate() && reminderSelectedDate.getMonth() === tom.getMonth() && reminderSelectedDate.getFullYear() === tom.getFullYear() ? '#fff' : COLORS.text;
                      })(), fontSize: 13, fontWeight: '600' }}>Mañana</Text>
                    </TouchableOpacity>
                  </View>

                  {/* Selector Estructurado de Fecha */}
                  {Platform.OS === 'web' ? (
                    <View style={{ marginBottom: 12 }}>
                      <TextInput
                        style={{
                          fontFamily: COLORS.fontFamily,
                          color: COLORS.text,
                          backgroundColor: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.03)',
                          padding: 8,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: COLORS.border,
                          fontSize: 13,
                        }}
                        {...({ type: 'date' } as any)}
                        value={(() => {
                          const yyyy = reminderSelectedDate.getFullYear();
                          const mm = String(reminderSelectedDate.getMonth() + 1).padStart(2, '0');
                          const dd = String(reminderSelectedDate.getDate()).padStart(2, '0');
                          return `${yyyy}-${mm}-${dd}`;
                        })()}
                        onChange={(e: any) => {
                          const val = e.target.value;
                          if (!val) return;
                          const [y, m, d] = val.split('-').map(Number);
                          const updated = new Date(reminderSelectedDate);
                          updated.setFullYear(y, m - 1, d);
                          updateReminderDateAndText(updated);
                        }}
                      />
                    </View>
                  ) : (
                    <TouchableOpacity
                      style={{
                        padding: 10,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: COLORS.border,
                        backgroundColor: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.03)',
                        marginBottom: 12,
                      }}
                      onPress={() => {
                        setShowDatePickerNative(true);
                      }}
                    >
                      <Text style={{ fontFamily: COLORS.fontFamily, color: COLORS.text, fontSize: 13 }}>
                        📅 {reminderSelectedDate.toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })}
                      </Text>
                    </TouchableOpacity>
                  )}

                  {/* PASO 2: SELECCIÓN DE MOMENTO / HORA */}
                  <Text style={{ fontFamily: COLORS.fontFamily, color: COLORS.bunkerAccent, fontSize: 11, fontWeight: 'bold', textTransform: 'uppercase', marginBottom: 6, letterSpacing: 0.5 }}>2. Elegir Hora / Momento</Text>

                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
                    <TouchableOpacity
                      style={{
                        paddingVertical: 7,
                        paddingHorizontal: 10,
                        borderRadius: 8,
                        backgroundColor: reminderTimeSlot === 'morning' ? COLORS.bunkerAccent : (isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.03)'),
                        borderWidth: 1,
                        borderColor: COLORS.border,
                      }}
                      onPress={() => {
                        setReminderTimeSlot('morning');
                        const updated = new Date(reminderSelectedDate);
                        updated.setHours(9, 0, 0, 0);
                        updateReminderDateAndText(updated);
                      }}
                    >
                      <Text style={{ fontFamily: COLORS.fontFamily, color: reminderTimeSlot === 'morning' ? '#fff' : COLORS.text, fontSize: 12, fontWeight: '600' }}>🌅 Mañana (09:00)</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={{
                        paddingVertical: 7,
                        paddingHorizontal: 10,
                        borderRadius: 8,
                        backgroundColor: reminderTimeSlot === 'afternoon' ? COLORS.bunkerAccent : (isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.03)'),
                        borderWidth: 1,
                        borderColor: COLORS.border,
                      }}
                      onPress={() => {
                        setReminderTimeSlot('afternoon');
                        const updated = new Date(reminderSelectedDate);
                        updated.setHours(15, 0, 0, 0);
                        updateReminderDateAndText(updated);
                      }}
                    >
                      <Text style={{ fontFamily: COLORS.fontFamily, color: reminderTimeSlot === 'afternoon' ? '#fff' : COLORS.text, fontSize: 12, fontWeight: '600' }}>☀️ Tarde (15:00)</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={{
                        paddingVertical: 7,
                        paddingHorizontal: 10,
                        borderRadius: 8,
                        backgroundColor: reminderTimeSlot === 'night' ? COLORS.bunkerAccent : (isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.03)'),
                        borderWidth: 1,
                        borderColor: COLORS.border,
                      }}
                      onPress={() => {
                        setReminderTimeSlot('night');
                        const updated = new Date(reminderSelectedDate);
                        updated.setHours(21, 0, 0, 0);
                        updateReminderDateAndText(updated);
                      }}
                    >
                      <Text style={{ fontFamily: COLORS.fontFamily, color: reminderTimeSlot === 'night' ? '#fff' : COLORS.text, fontSize: 12, fontWeight: '600' }}>🌙 Noche (21:00)</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={{
                        paddingVertical: 7,
                        paddingHorizontal: 10,
                        borderRadius: 8,
                        backgroundColor: reminderTimeSlot === 'custom' ? COLORS.bunkerAccent : (isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.03)'),
                        borderWidth: 1,
                        borderColor: COLORS.border,
                      }}
                      onPress={() => {
                        setReminderTimeSlot('custom');
                        setHourInputText(String(reminderSelectedDate.getHours()).padStart(2, '0'));
                        setMinuteInputText(String(reminderSelectedDate.getMinutes()).padStart(2, '0'));
                      }}
                    >
                      <Text style={{ fontFamily: COLORS.fontFamily, color: reminderTimeSlot === 'custom' ? '#fff' : COLORS.text, fontSize: 12, fontWeight: '600' }}>⏱️ Hora Exacta</Text>
                    </TouchableOpacity>
                  </View>

                  {reminderTimeSlot === 'custom' && (
                    <View style={{ marginBottom: 12, backgroundColor: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.02)', padding: 12, borderRadius: 12, borderWidth: 1, borderColor: COLORS.border, alignItems: 'center' }}>
                      <Text style={{ fontFamily: COLORS.fontFamily, color: COLORS.textMuted, fontSize: 10, marginBottom: 8, fontWeight: '700', textAlign: 'center', letterSpacing: 0.5 }}>
                        ⏱️ INGRESO MANUAL DE HORA
                      </Text>

                      {/* DISPLAY HORA Y MINUTOS */}
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                        {/* CAJA HORA */}
                        <View style={{ alignItems: 'center', width: 75 }}>
                          <Text style={{ fontFamily: COLORS.fontFamily, color: COLORS.textMuted, fontSize: 9, fontWeight: '700', marginBottom: 2, letterSpacing: 0.5 }}>HORA</Text>
                          <TextInput
                            style={{
                              fontFamily: COLORS.fontFamily,
                              color: COLORS.text,
                              fontSize: 22,
                              fontWeight: '800',
                              textAlign: 'center',
                              borderRadius: 10,
                              backgroundColor: isDark ? '#1A202C' : '#FFFFFF',
                              borderWidth: 2,
                              borderColor: COLORS.bunkerAccent,
                              width: 65,
                              height: 44,
                              padding: 0,
                            }}
                            keyboardType="numeric"
                            maxLength={2}
                            selectTextOnFocus
                            value={hourInputText}
                            onChangeText={(text) => {
                              const clean = text.replace(/[^0-9]/g, '');
                              setHourInputText(clean);
                              if (clean !== '') {
                                const val = Number(clean);
                                if (val >= 0 && val <= 23) {
                                  const updated = new Date(reminderSelectedDate);
                                  updated.setHours(val);
                                  setReminderSelectedDate(updated);
                                }
                              }
                            }}
                            onBlur={() => {
                              let val = Number(hourInputText);
                              if (isNaN(val) || val < 0) val = 0;
                              if (val > 23) val = 23;
                              const updated = new Date(reminderSelectedDate);
                              updated.setHours(val);
                              setReminderSelectedDate(updated);
                              setHourInputText(String(val).padStart(2, '0'));
                            }}
                          />
                        </View>

                        {/* SEPARADOR DOS PUNTOS */}
                        <Text style={{ fontFamily: COLORS.fontFamily, color: COLORS.text, fontSize: 22, fontWeight: '800', marginTop: 10 }}>:</Text>

                        {/* CAJA MINUTOS */}
                        <View style={{ alignItems: 'center', width: 75 }}>
                          <Text style={{ fontFamily: COLORS.fontFamily, color: COLORS.textMuted, fontSize: 9, fontWeight: '700', marginBottom: 2, letterSpacing: 0.5 }}>MINUTOS</Text>
                          <TextInput
                            style={{
                              fontFamily: COLORS.fontFamily,
                              color: COLORS.text,
                              fontSize: 22,
                              fontWeight: '800',
                              textAlign: 'center',
                              borderRadius: 10,
                              backgroundColor: isDark ? '#1A202C' : '#FFFFFF',
                              borderWidth: 2,
                              borderColor: COLORS.bunkerAccent,
                              width: 65,
                              height: 44,
                              padding: 0,
                            }}
                            keyboardType="numeric"
                            maxLength={2}
                            selectTextOnFocus
                            value={minuteInputText}
                            onChangeText={(text) => {
                              const clean = text.replace(/[^0-9]/g, '');
                              setMinuteInputText(clean);
                              if (clean !== '') {
                                const val = Number(clean);
                                if (val >= 0 && val <= 59) {
                                  const updated = new Date(reminderSelectedDate);
                                  updated.setMinutes(val);
                                  setReminderSelectedDate(updated);
                                }
                              }
                            }}
                            onBlur={() => {
                              let val = Number(minuteInputText);
                              if (isNaN(val) || val < 0) val = 0;
                              if (val > 59) val = 59;
                              const updated = new Date(reminderSelectedDate);
                              updated.setMinutes(val);
                              setReminderSelectedDate(updated);
                              setMinuteInputText(String(val).padStart(2, '0'));
                            }}
                          />
                        </View>
                      </View>

                      {/* PRESETS RÁPIDOS DE MINUTOS */}
                      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 6, marginTop: 10, width: '100%' }}>
                        {[0, 15, 30, 45].map((min) => (
                          <TouchableOpacity
                            key={min}
                            style={{
                              paddingVertical: 4,
                              paddingHorizontal: 10,
                              borderRadius: 8,
                              backgroundColor: reminderSelectedDate.getMinutes() === min ? COLORS.bunkerAccent : (isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)'),
                              borderWidth: 1,
                              borderColor: reminderSelectedDate.getMinutes() === min ? COLORS.bunkerAccent : COLORS.border,
                            }}
                            onPress={() => {
                              const updated = new Date(reminderSelectedDate);
                              updated.setMinutes(min);
                              updateReminderDateAndText(updated);
                            }}
                          >
                            <Text
                              style={{
                                fontFamily: COLORS.fontFamily,
                                color: reminderSelectedDate.getMinutes() === min ? '#fff' : COLORS.text,
                                fontSize: 11,
                                fontWeight: '700',
                              }}
                            >
                              :{String(min).padStart(2, '0')}
                            </Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    </View>
                  )}

                  {/* VISTA PREVIA DE LA PROGRAMACIÓN */}
                  <View style={{ padding: 8, borderRadius: 8, backgroundColor: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.02)', marginBottom: 12 }}>
                    <Text style={{ fontFamily: COLORS.fontFamily, color: COLORS.textMuted, fontSize: 11 }}>
                      🔔 Se notificará el <Text style={{ fontWeight: 'bold', color: COLORS.text }}>{reminderSelectedDate.toLocaleString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</Text>
                    </Text>
                  </View>

                  {/* BOTONES DE ACCIÓN */}
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 2 }}>
                    {(newNoteReminderAt && newNoteReminderAt > Date.now()) ? (
                      <TouchableOpacity 
                        style={{ paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, backgroundColor: 'rgba(233, 69, 96, 0.12)', borderWidth: 1, borderColor: '#E94560' }}
                        onPress={handleDeleteReminderFromModal}
                      >
                        <Text style={{ fontFamily: COLORS.fontFamily, color: '#E94560', fontWeight: '700', fontSize: 12 }}>🗑️ Eliminar</Text>
                      </TouchableOpacity>
                    ) : <View />}

                    <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                      <TouchableOpacity 
                        style={{ paddingVertical: 8, paddingHorizontal: 14, borderRadius: 8 }}
                        onPress={() => {
                          setShowDatePicker(false);
                        }}
                      >
                        <Text style={{ fontFamily: COLORS.fontFamily, color: COLORS.textMuted, fontWeight: '600', fontSize: 13 }}>Cancelar</Text>
                      </TouchableOpacity>

                      <TouchableOpacity 
                        style={{ paddingVertical: 8, paddingHorizontal: 18, borderRadius: 8, backgroundColor: COLORS.bunkerAccent }}
                        onPress={() => {
                          applyReminderDate(reminderSelectedDate);
                        }}
                      >
                        <Text style={{ fontFamily: COLORS.fontFamily, color: '#fff', fontWeight: '700', fontSize: 13 }}>Confirmar</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                </ScrollView>
              </Pressable>
            </Pressable>
          </KeyboardAvoidingView>
        </Modal>
      )}
          
          {/* NATIVE PICKERS */}
          {Platform.OS !== 'web' && showDatePickerNative && (
            <DateTimePicker
              value={reminderSelectedDate}
              mode="date"
              display="default"
              onChange={(event, selectedDate) => {
                if (event.type === 'set') {
                  setShowDatePickerNative(false);
                  if (selectedDate) {
                    const updated = new Date(reminderSelectedDate);
                    updated.setFullYear(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate());
                    updateReminderDateAndText(updated);
                  }
                } else if (event.type === 'dismissed') {
                  setShowDatePickerNative(false);
                }
              }}
            />
          )}

      {/* MODAL DE AVISO DE RECORDATORIOS (ESTILO BUNKER) */}
      <ReminderFeedbackModal
        feedback={reminderFeedback}
        onClose={() => setReminderFeedback(null)}
      />

      {/* PIN MODAL ESTILO BANCO GALICIA */}
      <Modal visible={pinModalVisible} animationType="slide" transparent onRequestClose={closePinModal}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={{ flex: 1 }}
        >
          <Pressable style={styles.pinModalOverlay} onPress={closePinModal}>
            <Pressable style={[styles.pinModalContent, { backgroundColor: COLORS.surface }]} onPress={() => {}}>
              <Text style={[styles.pinModalTitle, { color: COLORS.bunkerDark }]}>
                {hasStoredPin ? '🔐 Ingresá tu PIN' : '🛡️ ¡Creá tu PIN Maestro!'}
              </Text>
              <Text style={[styles.pinModalSubtitle, { color: COLORS.bunkerGray }]}>
                {hasStoredPin 
                  ? 'Ingresá tu PIN de seguridad para las notas.' 
                  : 'Aún no tenés un PIN. Ingresá exactamente 6 dígitos para definirlo ahora:'
                }
              </Text>
              
              {/* Contenedor Visual de PIN Boxes (Responsive) */}
              <View style={styles.pinModalBoxContainer}>
                {Array.from({ length: 6 }).map((_, index) => {
                  const isDigitEntered = index < pinInput.length;
                  return (
                    <View
                      key={index}
                      style={[
                        styles.pinModalBox,
                        { borderColor: COLORS.border, backgroundColor: COLORS.surface },
                        isDigitEntered && { borderColor: COLORS.bunkerDark },
                      ]}
                    >
                      <Text style={[styles.pinModalBoxText, isDigitEntered && { color: COLORS.bunkerDark }]}>
                        {isDigitEntered ? '•' : ''}
                      </Text>
                    </View>
                  );
                })}

                <TextInput
                  style={styles.pinModalHiddenInput}
                  value={pinInput}
                  onChangeText={(text) => setPinInput(text.replace(/[^0-9]/g, '').slice(0, 6))}
                  keyboardType="numeric"
                  secureTextEntry
                  maxLength={6}
                  autoFocus
                />
              </View>

              {isBiometricAvailable && (
                <TouchableOpacity
                  testID="biometric-trigger-button"
                  style={[styles.pinModalBiometricBtn, { backgroundColor: COLORS.surface, borderColor: COLORS.border }]}
                  onPress={() => pendingNote && tryBiometricAuth(pendingNote)}
                >
                  <MaterialIcons name="fingerprint" size={24} color={COLORS.bunkerAccent} />
                  <Text style={[styles.pinModalBiometricText, { color: COLORS.bunkerDark }]}>Desbloquear con Biometría</Text>
                </TouchableOpacity>
              )}

              <View style={styles.pinModalActions}>
                <TouchableOpacity 
                  style={[styles.pinModalCancel, { backgroundColor: COLORS.bunkerBg }]} 
                  onPress={closePinModal}
                >
                  <Text style={[styles.pinModalCancelText, { color: COLORS.bunkerGray }]}>Cancelar</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.pinModalVerify, { backgroundColor: COLORS.bunkerAccent }]}
                  onPress={validatePinAndOpen}
                >
                  <Text style={styles.pinModalVerifyText}>Confirmar</Text>
                </TouchableOpacity>
              </View>
            </Pressable>
          </Pressable>
        </KeyboardAvoidingView>
      </Modal>

      {/* DASHBOARD AI MODAL */}
      <Modal
        visible={showDashboardAiModal}
        animationType="fade"
        transparent={true}
        statusBarTranslucent={true}
        onRequestClose={() => {
          if (!isAiLoading && !isAiRecording) {
            Keyboard.dismiss();
            setShowDashboardAiModal(false);
          }
        }}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={{ flex: 1 }}
        >
          <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 20 }}>
            <BlurView
              intensity={Platform.OS === 'ios' ? 40 : 80}
              tint={isDark ? 'dark' : 'dark'}
              style={[
                StyleSheet.absoluteFillObject,
                Platform.OS === 'web' ? { backdropFilter: 'blur(20px)', WebkitBackdropFilter: 'blur(20px)' } as any : null
              ]}
            />
            <Pressable 
              style={[StyleSheet.absoluteFillObject, { backgroundColor: 'rgba(0, 0, 0, 0.55)' }]} 
              onPress={() => {
                if (!isAiLoading && !isAiRecording) {
                  Keyboard.dismiss();
                  setShowDashboardAiModal(false);
                }
              }}
            />
            <Pressable 
              style={[
                styles.aiModalContent, 
                { 
                  backgroundColor: COLORS.surface, 
                  maxHeight: '85%',
                  width: '90%',
                  maxWidth: 380,
                }
              ]}
              onPress={() => {}}
            >
              <ScrollView
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ flexGrow: 1 }}
              >
                <View style={[styles.aiModalHeader, { justifyContent: 'space-between', alignItems: 'center', width: '100%' }]}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <View style={styles.aiModalIconContainer}>
                      <MaterialCommunityIcons name="robot" size={28} color="#fff" />
                    </View>
                    <Text style={[styles.aiModalTitle, { color: COLORS.bunkerDark, fontFamily: COLORS.fontFamily, fontSize: 20, fontWeight: '700' }]}>Asistente IA</Text>
                  </View>
                  <TouchableOpacity
                    style={[
                      styles.aiModalMicBtn,
                      isAiRecording 
                        ? { backgroundColor: COLORS.bunkerAccent, width: 40, height: 40, borderRadius: 20, justifyContent: 'center', alignItems: 'center' } 
                        : { backgroundColor: 'transparent', padding: 8, justifyContent: 'center', alignItems: 'center', borderWidth: 0 },
                    ]}
                    onPress={isAiRecording ? stopAiRecording : startAiRecording}
                    disabled={isAiLoading}
                  >
                    <MaterialIcons 
                      name={isAiRecording ? "stop" : "mic-none"} 
                      size={26} 
                      color={isAiRecording ? "#fff" : COLORS.bunkerAccent} 
                    />
                  </TouchableOpacity>
                </View>

                <View style={{ minHeight: 120, width: '100%', marginBottom: 20 }}>
                  <TextInput
                    style={[
                      styles.aiModalInput, 
                      { 
                        minHeight: 120,
                        backgroundColor: COLORS.bunkerBg, 
                        color: COLORS.bunkerDark,
                        borderColor: COLORS.border,
                        fontFamily: COLORS.fontFamily,
                        textAlignVertical: 'top',
                        paddingTop: 14,
                        paddingBottom: 14,
                      }
                    ]}
                    placeholder={isAiRecording ? "Escuchando audio..." : "Ej: Escribí un resumen de la reunión de hoy..."}
                    placeholderTextColor={COLORS.bunkerGray}
                    value={aiPrompt}
                    onChangeText={setAiPrompt}
                    multiline
                    numberOfLines={4}
                    editable={!isAiLoading && !isAiRecording}
                  />
                </View>

                <View style={{ flexDirection: 'row', gap: 12, marginTop: 'auto' }}>
                  <TouchableOpacity
                    disabled={isAiLoading || isAiRecording}
                    onPress={() => {
                      Keyboard.dismiss();
                      setShowDashboardAiModal(false);
                    }}
                    style={{ 
                      flex: 1, 
                      paddingVertical: 14, 
                      borderRadius: 12, 
                      alignItems: 'center', 
                      backgroundColor: COLORS.bunkerBg, 
                      borderWidth: 1, 
                      borderColor: COLORS.border,
                      opacity: (isAiLoading || isAiRecording) ? 0.5 : 1
                    }}
                  >
                    <Text style={{ color: COLORS.text, fontFamily: COLORS.fontFamily, fontWeight: '600' }}>Cancelar</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    disabled={isAiLoading || isAiRecording || !aiPrompt.trim()}
                    onPress={handleDashboardAiSubmit}
                    style={{ 
                      flex: 1, 
                      paddingVertical: 14, 
                      backgroundColor: COLORS.bunkerAccent, 
                      borderRadius: 12, 
                      alignItems: 'center',
                      opacity: (isAiLoading || isAiRecording || !aiPrompt.trim()) ? 0.5 : 1
                    }}
                  >
                    {isAiLoading ? (
                      <ActivityIndicator size="small" color="#fff" />
                    ) : (
                      <Text style={{ color: '#fff', fontFamily: COLORS.fontFamily, fontWeight: '700' }}>Generar</Text>
                    )}
                  </TouchableOpacity>
                </View>
              </ScrollView>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* BACKUP MODAL */}
      <Modal visible={backupModalVisible} animationType="fade" transparent onRequestClose={() => setBackupModalVisible(false)}>
        <Pressable style={styles.pinModalOverlay} onPress={() => setBackupModalVisible(false)}>
          <Pressable 
            style={[
              styles.pinModalContent, 
              { 
                backgroundColor: COLORS.surface, 
                maxHeight: '85%', 
                width: '90%', 
                maxWidth: 360,
                alignItems: 'stretch',
                paddingHorizontal: 20
              }
            ]} 
            onPress={() => {}}
          >
            <Text style={[styles.pinModalTitle, { color: COLORS.bunkerDark, marginBottom: 4, textAlign: 'center' }]}>
              Copia de Seguridad
            </Text>
            <Text style={[styles.pinModalSubtitle, { color: COLORS.bunkerGray, marginBottom: 16, textAlign: 'center' }]}>
              Resguardá tus notas y bóvedas seguras.
            </Text>

            <ScrollView 
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ paddingBottom: 10 }}
            >
              {/* SECCIÓN 1: RESPALDO LOCAL */}
              <Text style={{ color: COLORS.bunkerDark, fontSize: 14, fontWeight: '700', marginBottom: 10, fontFamily: COLORS.fontFamily }}>
                Respaldo Local (.bunker)
              </Text>

              <TouchableOpacity
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  paddingVertical: 12,
                  paddingHorizontal: 16,
                  borderRadius: 12,
                  backgroundColor: COLORS.bunkerBg,
                  borderWidth: 1,
                  borderColor: COLORS.border,
                  marginBottom: 10,
                  gap: 12
                }}
                onPress={handleExport}
              >
                <MaterialIcons name="file-upload" size={22} color={COLORS.bunkerAccent} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: COLORS.bunkerDark, fontSize: 15, fontWeight: '700', fontFamily: COLORS.fontFamily }}>Exportar archivo</Text>
                  <Text style={{ color: COLORS.bunkerGray, fontSize: 12, fontFamily: COLORS.fontFamily }}>Crea un archivo local encriptado</Text>
                </View>
              </TouchableOpacity>

              <TouchableOpacity
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  paddingVertical: 12,
                  paddingHorizontal: 16,
                  borderRadius: 12,
                  backgroundColor: COLORS.bunkerBg,
                  borderWidth: 1,
                  borderColor: COLORS.border,
                  marginBottom: 16,
                  gap: 12
                }}
                onPress={handleImport}
              >
                <MaterialIcons name="file-download" size={22} color={COLORS.bunkerAccent} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: COLORS.bunkerDark, fontSize: 15, fontWeight: '700', fontFamily: COLORS.fontFamily }}>Importar archivo</Text>
                  <Text style={{ color: COLORS.bunkerGray, fontSize: 12, fontFamily: COLORS.fontFamily }}>Restaura notas desde tu dispositivo</Text>
                </View>
              </TouchableOpacity>

              {/* LÍNEA DIVISORIA */}
              <View style={{ height: 1, backgroundColor: COLORS.border, marginBottom: 16 }} />

              {/* SECCIÓN 2: GOOGLE DRIVE */}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10, gap: 8 }}>
                <Text style={{ color: COLORS.bunkerDark, fontSize: 14, fontWeight: '700', fontFamily: COLORS.fontFamily, flexShrink: 1 }}>
                  Copia en la Nube (Google Drive)
                </Text>
                <View style={{ 
                  flexDirection: 'row', 
                  alignItems: 'center', 
                  gap: 4, 
                  backgroundColor: COLORS.bunkerBg, 
                  paddingHorizontal: 6, 
                  paddingVertical: 2, 
                  borderRadius: 6, 
                  borderWidth: 1, 
                  borderColor: COLORS.border 
                }}>
                  <MaterialIcons name="security" size={12} color={COLORS.bunkerAccent} />
                  <Text style={{ color: COLORS.bunkerAccent, fontSize: 10, fontWeight: '700', fontFamily: COLORS.fontFamily }}>Zero-Knowledge</Text>
                </View>
              </View>

              {backupLoading ? (
                <View style={{ paddingVertical: 30, alignItems: 'center', gap: 10 }}>
                  <ActivityIndicator size="large" color={COLORS.bunkerAccent} />
                  <Text style={{ color: COLORS.bunkerGray, fontSize: 13, fontFamily: COLORS.fontFamily }}>Procesando en la nube...</Text>
                </View>
              ) : !googleStatus.isConnected ? (
                <TouchableOpacity
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    paddingVertical: 12,
                    paddingHorizontal: 16,
                    borderRadius: 12,
                    backgroundColor: COLORS.bunkerBg,
                    borderWidth: 1,
                    borderColor: COLORS.border,
                    marginBottom: 12,
                    gap: 12
                  }}
                  onPress={handleGoogleConnect}
                >
                  <MaterialCommunityIcons name="google-drive" size={22} color={COLORS.bunkerAccent} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: COLORS.bunkerDark, fontSize: 15, fontWeight: '700', fontFamily: COLORS.fontFamily }}>Vincular Google Drive</Text>
                    <Text style={{ color: COLORS.bunkerGray, fontSize: 12, fontFamily: COLORS.fontFamily }}>Conectá tu cuenta para el respaldo en la nube</Text>
                  </View>
                </TouchableOpacity>
              ) : (
                <View style={{ gap: 12 }}>
                  {/* Ficha de cuenta vinculada */}
                  <View style={{ backgroundColor: COLORS.bunkerBg, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: COLORS.border }}>
                    <Text style={{ color: COLORS.bunkerDark, fontSize: 13, fontWeight: '600', fontFamily: COLORS.fontFamily }}>
                      Cuenta: <Text style={{ color: COLORS.bunkerGray, fontWeight: 'normal' }}>{googleStatus.userEmail}</Text>
                    </Text>
                    <Text style={{ color: COLORS.bunkerDark, fontSize: 11, fontWeight: '600', fontFamily: COLORS.fontFamily, marginTop: 4 }}>
                      Última copia: <Text style={{ color: COLORS.bunkerGray, fontWeight: 'normal' }}>
                        {googleStatus.lastBackupAt ? new Date(googleStatus.lastBackupAt).toLocaleString() : 'Nunca'}
                      </Text>
                    </Text>
                  </View>

                  {/* Configuración Auto-Backup */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <View style={{ flex: 1, marginRight: 8 }}>
                      <Text style={{ color: COLORS.bunkerDark, fontSize: 14, fontWeight: '600', fontFamily: COLORS.fontFamily }}>Copia automática</Text>
                      <Text style={{ color: COLORS.bunkerGray, fontSize: 11, fontFamily: COLORS.fontFamily }}>Respalda en segundo plano</Text>
                    </View>
                    <Switch
                      value={autoBackupEnabled}
                      trackColor={{ false: COLORS.border, true: COLORS.bunkerAccent }}
                      thumbColor="#FFFFFF"
                      onValueChange={async (val) => {
                        setAutoBackupEnabled(val);
                        await AsyncStorage.setItem('@bunker_auto_backup_enabled', val ? 'true' : 'false');
                      }}
                    />
                  </View>

                  {autoBackupEnabled && (
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 10 }}>
                      <Text style={{ color: COLORS.bunkerDark, fontSize: 13, fontFamily: COLORS.fontFamily }}>Frecuencia:</Text>
                      <View style={{ flexDirection: 'row', gap: 6 }}>
                        {(['daily', 'weekly'] as const).map((freq) => (
                          <TouchableOpacity
                            key={freq}
                            style={{
                              paddingVertical: 5,
                              paddingHorizontal: 10,
                              borderRadius: 8,
                              backgroundColor: backupFrequency === freq ? COLORS.bunkerAccent : COLORS.bunkerBg,
                              borderWidth: 1,
                              borderColor: COLORS.border
                            }}
                            onPress={async () => {
                              setBackupFrequency(freq);
                              await AsyncStorage.setItem('@bunker_backup_frequency', freq);
                            }}
                          >
                            <Text style={{ color: backupFrequency === freq ? '#FFFFFF' : COLORS.bunkerDark, fontSize: 12, fontWeight: '600', fontFamily: COLORS.fontFamily }}>
                              {freq === 'daily' ? 'Diario' : 'Semanal'}
                            </Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    </View>
                  )}

                  {/* Configuración de archivos pesados (Multimedia) */}
                  <View style={{ gap: 4 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                      <View style={{ flex: 1, marginRight: 8 }}>
                        <Text style={{ color: COLORS.bunkerDark, fontSize: 14, fontWeight: '600', fontFamily: COLORS.fontFamily }}>Respaldar fotos y audios</Text>
                        <Text style={{ color: COLORS.bunkerGray, fontSize: 11, fontFamily: COLORS.fontFamily }}>Sincronización incremental individual</Text>
                      </View>
                      <Switch
                        value={backupMediaEnabled}
                        trackColor={{ false: COLORS.border, true: COLORS.bunkerAccent }}
                        thumbColor="#FFFFFF"
                        onValueChange={async (val) => {
                          setBackupMediaEnabled(val);
                          await AsyncStorage.setItem('@bunker_backup_media_enabled', val ? 'true' : 'false');
                        }}
                      />
                    </View>
                    <Text style={{ color: COLORS.bunkerAccent, fontSize: 10, fontStyle: 'italic', fontFamily: COLORS.fontFamily }}>
                      ⚠️ Nota: Los audios grabados consumen más datos. Se sugiere realizar copias bajo conexión Wi-Fi.
                    </Text>
                  </View>

                  {/* Acciones Drive */}
                  <View style={{ flexDirection: 'row', gap: 10, marginTop: 6 }}>
                    <TouchableOpacity
                      style={{
                        flex: 1,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        paddingVertical: 12,
                        borderRadius: 10,
                        backgroundColor: COLORS.bunkerBg,
                        borderWidth: 1,
                        borderColor: COLORS.border,
                        gap: 6
                      }}
                      onPress={handleGoogleBackupNow}
                    >
                      <MaterialIcons name="cloud-upload" size={18} color={COLORS.bunkerAccent} />
                      <Text style={{ color: COLORS.bunkerDark, fontSize: 13, fontWeight: '700', fontFamily: COLORS.fontFamily }}>Subir copia</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={{
                        flex: 1,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        paddingVertical: 12,
                        borderRadius: 10,
                        backgroundColor: COLORS.bunkerBg,
                        borderWidth: 1,
                        borderColor: COLORS.border,
                        gap: 6
                      }}
                      onPress={handleGoogleRestore}
                    >
                      <MaterialIcons name="cloud-download" size={18} color={COLORS.bunkerAccent} />
                      <Text style={{ color: COLORS.bunkerDark, fontSize: 13, fontWeight: '700', fontFamily: COLORS.fontFamily }}>Descargar</Text>
                    </TouchableOpacity>
                  </View>

                  {/* Desvincular Cuenta */}
                  <TouchableOpacity
                    style={{
                      alignSelf: 'center',
                      paddingVertical: 4,
                      marginTop: 4
                    }}
                    onPress={handleGoogleDisconnect}
                  >
                    <Text style={{ color: COLORS.bunkerAccent, fontSize: 13, fontWeight: '600', fontFamily: COLORS.fontFamily }}>
                      Desvincular cuenta de Google
                    </Text>
                  </TouchableOpacity>
                </View>
              )}

              {/* CONFIGURACIÓN AVANZADA COLAPSABLE */}
              <View style={{ marginTop: 16 }}>
                <TouchableOpacity
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    paddingVertical: 8,
                    borderTopWidth: 1,
                    borderTopColor: COLORS.border,
                    paddingTop: 12
                  }}
                  onPress={() => setShowAdvancedBackup(!showAdvancedBackup)}
                >
                  <Text style={{ color: COLORS.bunkerDark, fontSize: 13, fontWeight: '700', fontFamily: COLORS.fontFamily }}>
                    ⚙️ Configuración Avanzada Cloud
                  </Text>
                  <MaterialIcons 
                    name={showAdvancedBackup ? "expand-less" : "expand-more"} 
                    size={20} 
                    color={COLORS.bunkerGray} 
                  />
                </TouchableOpacity>

                {showAdvancedBackup && (
                  <View style={{ marginTop: 10, gap: 10, paddingBottom: 10 }}>
                    {/* INPUT CLIENT ID */}
                    <Text style={{ color: COLORS.bunkerDark, fontSize: 12, fontWeight: '600', fontFamily: COLORS.fontFamily }}>
                      Google Client ID (OAuth2 Web)
                    </Text>
                    <TextInput
                      style={{
                        backgroundColor: COLORS.bunkerBg,
                        color: COLORS.text || COLORS.bunkerDark,
                        padding: 10,
                        borderRadius: 10,
                        fontFamily: COLORS.fontFamily,
                        borderWidth: 1,
                        borderColor: COLORS.border,
                        fontSize: 12
                      }}
                      placeholder="Pegá tu Google Client ID de tipo Web"
                      placeholderTextColor={COLORS.bunkerGray}
                      value={googleClientId}
                      onChangeText={setGoogleClientId}
                      autoCapitalize="none"
                      autoCorrect={false}
                    />

                    {/* INPUT CLIENT SECRET */}
                    <Text style={{ color: COLORS.bunkerDark, fontSize: 12, fontWeight: '600', fontFamily: COLORS.fontFamily }}>
                      Google Client Secret (OAuth2 Web)
                    </Text>
                    <TextInput
                      style={{
                        backgroundColor: COLORS.bunkerBg,
                        color: COLORS.text || COLORS.bunkerDark,
                        padding: 10,
                        borderRadius: 10,
                        fontFamily: COLORS.fontFamily,
                        borderWidth: 1,
                        borderColor: COLORS.border,
                        fontSize: 12
                      }}
                      placeholder="Pegá tu Google Client Secret (GOCSPX-...)"
                      placeholderTextColor={COLORS.bunkerGray}
                      value={googleClientSecret}
                      onChangeText={setGoogleClientSecret}
                      autoCapitalize="none"
                      autoCorrect={false}
                    />

                    {/* INPUT REDIRECT URI */}
                    <Text style={{ color: COLORS.bunkerDark, fontSize: 12, fontWeight: '600', fontFamily: COLORS.fontFamily }}>
                      Redirect URI / Proxy URL (Opcional)
                    </Text>
                    <TextInput
                      style={{
                        backgroundColor: COLORS.bunkerBg,
                        color: COLORS.text || COLORS.bunkerDark,
                        padding: 10,
                        borderRadius: 10,
                        fontFamily: COLORS.fontFamily,
                        borderWidth: 1,
                        borderColor: COLORS.border,
                        fontSize: 12
                      }}
                      placeholder="Ej: https://tu-proxy.vercel.app/oauth"
                      placeholderTextColor={COLORS.bunkerGray}
                      value={googleRedirectUri}
                      onChangeText={setGoogleRedirectUri}
                      autoCapitalize="none"
                      autoCorrect={false}
                    />

                    <Text style={{ color: COLORS.bunkerGray, fontSize: 10, fontFamily: COLORS.fontFamily, lineHeight: 14 }}>
                      ⚠️ <Text style={{ fontWeight: 'bold' }}>Importante:</Text> En Google Cloud Console, el cliente OAuth2 debe crearse como de tipo <Text style={{ fontWeight: 'bold', color: COLORS.bunkerAccent }}>Web Application</Text>. Si usás un proxy redireccionador, configurá su URL arriba.
                    </Text>
                    <TouchableOpacity
                      style={{
                        backgroundColor: COLORS.bunkerAccent,
                        paddingVertical: 10,
                        borderRadius: 8,
                        alignItems: 'center',
                        justifyContent: 'center',
                        marginTop: 4
                      }}
                      onPress={async () => {
                        try {
                          const cleanId = googleClientId.trim();
                          const cleanSecret = googleClientSecret.trim();
                          const cleanUri = googleRedirectUri.trim();
                          
                          await AsyncStorage.setItem('@bunker_google_client_id', cleanId);
                          GoogleDriveService.setClientId(cleanId);

                          const { storeSecureCredential } = require('./src/notes/encryption');
                          await storeSecureCredential('google_drive_client_secret', cleanSecret);
                          GoogleDriveService.setClientSecret(cleanSecret);

                          await AsyncStorage.setItem('@bunker_google_redirect_uri', cleanUri);
                          GoogleDriveService.setRedirectUri(cleanUri);

                          Alert.alert('Configuración guardada', 'Las credenciales de Google Drive se actualizaron.');
                        } catch (err) {
                          Alert.alert('Error', 'No se pudo guardar la configuración.');
                        }
                      }}
                    >
                      <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700', fontFamily: COLORS.fontFamily }}>
                        Guardar Configuración
                      </Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            </ScrollView>

            <TouchableOpacity
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                paddingVertical: 12,
                borderRadius: 12,
                backgroundColor: COLORS.bunkerBg,
                borderWidth: 1,
                borderColor: COLORS.border,
                width: '100%',
                marginTop: 12,
                gap: 8
              }}
              onPress={() => setBackupModalVisible(false)}
            >
              <MaterialIcons name="close" size={18} color={COLORS.bunkerGray} />
              <Text style={{ color: COLORS.bunkerDark, fontSize: 15, fontWeight: '600', fontFamily: COLORS.fontFamily }}>Cerrar</Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
      </Modal>

      {/* AI CONFIG MODAL */}
      <Modal 
        visible={aiConfigModal} 
        transparent 
        animationType="fade" 
        statusBarTranslucent={true}
        onRequestClose={() => setAiConfigModal(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={{ flex: 1 }}
        >
          <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 24 }}>
            <BlurView
              intensity={Platform.OS === 'ios' ? 40 : 80}
              tint={isDark ? 'dark' : 'dark'}
              style={[
                StyleSheet.absoluteFillObject,
                Platform.OS === 'web' ? { backdropFilter: 'blur(20px)', WebkitBackdropFilter: 'blur(20px)' } as any : null
              ]}
            />
            <Pressable 
              style={[StyleSheet.absoluteFillObject, { backgroundColor: 'rgba(0,0,0,0.55)' }]} 
              onPress={() => setAiConfigModal(false)} 
            />
            <View style={{ backgroundColor: COLORS.surface, width: '100%', maxWidth: 360, maxHeight: '90%', borderRadius: 20, borderWidth: 1, borderColor: COLORS.border, overflow: 'hidden' }}>
              <ScrollView contentContainerStyle={{ padding: 20 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
                {/* Header con Título y Botón Cerrar X */}
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                  <Text style={{ fontFamily: COLORS.fontFamily, fontSize: 18, color: COLORS.text, fontWeight: '700' }}>Configuración de IA</Text>
                  <TouchableOpacity 
                    onPress={() => setAiConfigModal(false)}
                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    style={{ padding: 6, borderRadius: 20, backgroundColor: COLORS.bunkerBg, borderWidth: 1, borderColor: COLORS.border }}
                  >
                    <MaterialIcons name="close" size={18} color={COLORS.text} />
                  </TouchableOpacity>
                </View>
                
                <Text style={{ color: COLORS.textMuted, marginBottom: 8, fontFamily: COLORS.fontFamily, fontSize: 13, fontWeight: '600', textTransform: 'uppercase' }}>Proveedor</Text>
                <View style={{ flexDirection: 'row', marginBottom: 8, gap: 8 }}>
                  <TouchableOpacity onPress={() => handleSelectAiProvider('gemini')} style={{ flex: 1, padding: 12, backgroundColor: aiProvider === 'gemini' ? COLORS.bunkerAccent : COLORS.bunkerBg, borderRadius: 12, alignItems: 'center', borderWidth: 1, borderColor: aiProvider === 'gemini' ? 'transparent' : COLORS.border }}>
                    <Text style={{ color: aiProvider === 'gemini' ? '#fff' : COLORS.text, fontFamily: COLORS.fontFamily, fontWeight: '700' }}>Gemini</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleSelectAiProvider('groq')} style={{ flex: 1, padding: 12, backgroundColor: aiProvider === 'groq' ? COLORS.bunkerAccent : COLORS.bunkerBg, borderRadius: 12, alignItems: 'center', borderWidth: 1, borderColor: aiProvider === 'groq' ? 'transparent' : COLORS.border }}>
                    <Text style={{ color: aiProvider === 'groq' ? '#fff' : COLORS.text, fontFamily: COLORS.fontFamily, fontWeight: '700' }}>Groq</Text>
                  </TouchableOpacity>
                </View>
                <View style={{ flexDirection: 'row', marginBottom: 16, gap: 8 }}>
                  <TouchableOpacity onPress={() => handleSelectAiProvider('openrouter')} style={{ flex: 1, padding: 12, backgroundColor: aiProvider === 'openrouter' ? COLORS.bunkerAccent : COLORS.bunkerBg, borderRadius: 12, alignItems: 'center', borderWidth: 1, borderColor: aiProvider === 'openrouter' ? 'transparent' : COLORS.border }}>
                    <Text style={{ color: aiProvider === 'openrouter' ? '#fff' : COLORS.text, fontFamily: COLORS.fontFamily, fontWeight: '700' }}>OpenRouter</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleSelectAiProvider('openai')} style={{ flex: 1, padding: 12, backgroundColor: aiProvider === 'openai' ? COLORS.bunkerAccent : COLORS.bunkerBg, borderRadius: 12, alignItems: 'center', borderWidth: 1, borderColor: aiProvider === 'openai' ? 'transparent' : COLORS.border }}>
                    <Text style={{ color: aiProvider === 'openai' ? '#fff' : COLORS.text, fontFamily: COLORS.fontFamily, fontWeight: '700' }}>OpenAI</Text>
                  </TouchableOpacity>
                </View>

                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <Text style={{ color: COLORS.textMuted, fontFamily: COLORS.fontFamily, fontSize: 13, fontWeight: '600', textTransform: 'uppercase' }}>API Key (Local y Cifrada)</Text>
                  {hasSavedAiKey && (
                    <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: '#10b98120', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8 }}>
                      <Text style={{ color: '#10b981', fontSize: 11, fontWeight: '700', fontFamily: COLORS.fontFamily }}>● Guardada</Text>
                    </View>
                  )}
                </View>

                <View style={{ position: 'relative', marginBottom: 12 }}>
                  <TextInput 
                    style={{ backgroundColor: COLORS.bunkerBg, color: COLORS.text, padding: 14, paddingRight: aiKey ? 42 : 14, borderRadius: 12, fontFamily: COLORS.fontFamily, borderWidth: 1, borderColor: COLORS.border, fontSize: 15 }}
                    placeholder={hasSavedAiKey ? "•••••••••••• (Cambiar)" : "Pegá tu API Key acá"}
                    placeholderTextColor={COLORS.textMuted}
                    secureTextEntry
                    value={aiKey}
                    onChangeText={handleApiKeyChange}
                  />
                  {aiKey.length > 0 && (
                    <TouchableOpacity 
                      onPress={() => handleApiKeyChange('')}
                      style={{ position: 'absolute', right: 12, top: 14, padding: 4 }}
                      hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    >
                      <MaterialIcons name="close" size={18} color={COLORS.textMuted} />
                    </TouchableOpacity>
                  )}
                </View>

                {hasSavedAiKey && (
                  <TouchableOpacity
                    onPress={async () => {
                      const { storeSecureCredential } = require('./src/notes/encryption');
                      await storeSecureCredential(`app_ai_key_${aiProvider}`, '');
                      setHasSavedAiKey(false);
                      setAiKey('');
                      Alert.alert('Key Eliminada', `Se eliminó la clave guardada de ${aiProvider.toUpperCase()}.`);
                    }}
                    style={{ alignSelf: 'flex-start', marginTop: -4, marginBottom: 12 }}
                  >
                    <Text style={{ color: '#ef4444', fontFamily: COLORS.fontFamily, fontSize: 12, fontWeight: '600' }}>
                      🗑️ Eliminar Key Guardada
                    </Text>
                  </TouchableOpacity>
                )}

                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <Text style={{ color: COLORS.textMuted, fontFamily: COLORS.fontFamily, fontSize: 13, fontWeight: '600', textTransform: 'uppercase' }}>Modelo de IA</Text>
                  <TouchableOpacity 
                    onPress={() => loadModelsForProvider(aiProvider)}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <MaterialIcons name="refresh" size={14} color={COLORS.bunkerAccent} />
                    <Text style={{ color: COLORS.bunkerAccent, fontSize: 12, fontWeight: '600', fontFamily: COLORS.fontFamily }}>
                      {isDiscoveringModels ? 'Detectando...' : 'Detectar'}
                    </Text>
                  </TouchableOpacity>
                </View>

                {/* Selector / Burger Menu de Modelo (Táctil, Pastel y Simétrico) */}
                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={() => {
                    if (discoveredModels.length === 0 && !isDiscoveringModels) {
                      loadModelsForProvider(aiProvider);
                    }
                    setShowModelDropdown(prev => !prev);
                  }}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    backgroundColor: `${COLORS.bunkerAccent}1F`,
                    borderRadius: 12,
                    borderWidth: 1.5,
                    borderColor: showModelDropdown ? COLORS.bunkerAccent : `${COLORS.bunkerAccent}50`,
                    paddingHorizontal: 16,
                    paddingVertical: 14,
                    minHeight: 52,
                    marginBottom: showModelDropdown ? 8 : 16,
                  }}
                >
                  <Text 
                    numberOfLines={1}
                    style={{ 
                      flex: 1,
                      color: COLORS.text, 
                      fontFamily: COLORS.fontFamily, 
                      fontSize: 14, 
                      fontWeight: '600',
                      marginRight: 8
                    }}
                  >
                    {aiModel || (
                      aiProvider === 'gemini' ? 'gemini-3.5-flash' :
                      aiProvider === 'groq' ? 'llama-3.3-70b-versatile' :
                      aiProvider === 'openrouter' ? 'openrouter/free' :
                      'gpt-4o-mini'
                    )}
                  </Text>
                  <MaterialIcons 
                    name={showModelDropdown ? "menu-open" : "menu"} 
                    size={22} 
                    color={COLORS.bunkerAccent} 
                  />
                </TouchableOpacity>

                {/* Dropdown Menu Desplegable */}
                {showModelDropdown && (
                  <View style={{
                    backgroundColor: COLORS.bunkerBg,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: COLORS.border,
                    marginBottom: 16,
                    maxHeight: 220,
                    overflow: 'hidden'
                  }}>
                    {isDiscoveringModels ? (
                      <View style={{ padding: 16, alignItems: 'center' }}>
                        <Text style={{ color: COLORS.textMuted, fontSize: 13, fontFamily: COLORS.fontFamily }}>
                          Buscando modelos en tu cuenta...
                        </Text>
                      </View>
                    ) : discoveredModels.length === 0 ? (
                      <TouchableOpacity 
                        onPress={() => loadModelsForProvider(aiProvider)}
                        style={{ padding: 16, alignItems: 'center' }}
                      >
                        <Text style={{ color: COLORS.bunkerAccent, fontSize: 13, fontFamily: COLORS.fontFamily, fontWeight: '600' }}>
                          ⚡ Tocá acá para detectar modelos disponibles
                        </Text>
                      </TouchableOpacity>
                    ) : (
                      <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled">
                        {discoveredModels.map((m) => {
                          const isSelected = aiModel === m;
                          return (
                            <TouchableOpacity
                              key={m}
                              onPress={() => {
                                setAiModel(m);
                                setShowModelDropdown(false);
                              }}
                              style={{
                                flexDirection: 'row',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                paddingVertical: 12,
                                paddingHorizontal: 16,
                                backgroundColor: isSelected ? `${COLORS.bunkerAccent}25` : 'transparent',
                                borderBottomWidth: 1,
                                borderBottomColor: COLORS.border + '30'
                              }}
                            >
                              <Text style={{
                                color: isSelected ? COLORS.bunkerAccent : COLORS.text,
                                fontFamily: COLORS.fontFamily,
                                fontSize: 13,
                                fontWeight: isSelected ? '700' : '500'
                              }}>
                                {m}
                              </Text>
                              {isSelected && (
                                <MaterialIcons name="check" size={16} color={COLORS.bunkerAccent} />
                              )}
                            </TouchableOpacity>
                          );
                        })}
                      </ScrollView>
                    )}

                    {/* Input para modelo custom opcional */}
                    <View style={{ 
                      paddingHorizontal: 12, 
                      paddingVertical: 8, 
                      borderTopWidth: 1, 
                      borderTopColor: COLORS.border + '60',
                      backgroundColor: COLORS.surface 
                    }}>
                      <TextInput
                        placeholder="O escribir otro modelo custom..."
                        placeholderTextColor={COLORS.textMuted}
                        value={aiModel}
                        onChangeText={setAiModel}
                        style={{
                          color: COLORS.text,
                          fontSize: 12,
                          fontFamily: COLORS.fontFamily,
                          paddingVertical: 6,
                          paddingHorizontal: 10,
                          backgroundColor: COLORS.bunkerBg,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: COLORS.border
                        }}
                      />
                    </View>
                  </View>
                )}

                <TouchableOpacity 
                  onPress={() => {
                    let url = 'https://aistudio.google.com/app/apikey';
                    if (aiProvider === 'groq') {
                      url = 'https://console.groq.com/keys';
                    } else if (aiProvider === 'openrouter') {
                      url = 'https://openrouter.ai/keys';
                    } else if (aiProvider === 'openai') {
                      url = 'https://platform.openai.com/api-keys';
                    }
                    Linking.openURL(url).catch(err => console.error("Error opening API Key link", err));
                  }}
                  style={{ marginBottom: 20, alignSelf: 'center' }}
                >
                  <Text style={{ color: COLORS.bunkerAccent, fontFamily: COLORS.fontFamily, fontSize: 13, textDecorationLine: 'underline', fontWeight: '500' }}>
                    {aiProvider === 'gemini' && 'Obtener API Key de Gemini ↗'}
                    {aiProvider === 'groq' && 'Obtener API Key de Groq ↗'}
                    {aiProvider === 'openrouter' && 'Obtener API Key de OpenRouter ↗'}
                    {aiProvider === 'openai' && 'Obtener API Key de OpenAI ↗'}
                  </Text>
                </TouchableOpacity>

                <View style={{ flexDirection: 'row', gap: 12 }}>
                  <TouchableOpacity 
                    disabled={isValidatingKey}
                    onPress={() => setAiConfigModal(false)} 
                    style={{ 
                      flex: 1, 
                      paddingVertical: 14, 
                      borderRadius: 12, 
                      alignItems: 'center', 
                      backgroundColor: COLORS.bunkerBg, 
                      borderWidth: 1, 
                      borderColor: COLORS.border,
                      opacity: isValidatingKey ? 0.5 : 1
                    }}
                  >
                    <Text style={{ color: COLORS.text, fontFamily: COLORS.fontFamily, fontWeight: '600' }}>Cancelar</Text>
                  </TouchableOpacity>
                  <TouchableOpacity 
                    disabled={isValidatingKey}
                    onPress={async () => {
                      const { getSecureCredential, storeSecureCredential } = require('./src/notes/encryption');
                      const keyToUse = aiKey.trim() || (hasSavedAiKey ? await getSecureCredential(`app_ai_key_${aiProvider}`) : '');
                      
                      if (!keyToUse) {
                        Alert.alert('Falta Información', 'Por favor, ingresá una API Key de IA antes de guardar.');
                        return;
                      }
                      
                      setIsValidatingKey(true);
                      try {
                        const validation = await AIService.validateKey(keyToUse, aiProvider, aiModel);
                        if (validation.success) {
                          const modelToSave = validation.detectedModel || aiModel || sanitizeModel(aiProvider, '');
                          await storeSecureCredential('app_ai_provider', aiProvider);
                          await storeSecureCredential('app_ai_key', keyToUse);
                          await storeSecureCredential(`app_ai_key_${aiProvider}`, keyToUse);
                          await storeSecureCredential(`app_ai_model_${aiProvider}`, modelToSave);
                          setAiModel(modelToSave);
                          setHasSavedAiKey(true);
                          setAiKey('');
                          setAiConfigModal(false);
                          Alert.alert('Éxito', `La configuración de ${aiProvider.toUpperCase()} es correcta y se guardó de forma segura.${validation.detectedModel ? `\n\nModelo configurado: ${validation.detectedModel}` : ''}`);
                        } else {
                          const errorMsg = validation.error || 'Respuesta inesperada del proveedor.';
                          Alert.alert(
                            'Error de Validación',
                            `[LOG DE DIAGNÓSTICO DE ${aiProvider.toUpperCase()}]\n` +
                            `---------------------------\n` +
                            `${errorMsg}\n` +
                            `---------------------------\n\n` +
                            `¿Querés corregir la API Key o preferís guardarla de todos modos?`,
                            [
                              {
                                text: 'Cerrar',
                                style: 'cancel',
                                onPress: () => {
                                  setAiConfigModal(false);
                                }
                              },
                              {
                                text: 'Corregir Key',
                                onPress: () => {}
                              },
                              {
                                text: 'Guardar de todos modos',
                                style: 'destructive',
                                onPress: async () => {
                                  try {
                                    await storeSecureCredential('app_ai_provider', aiProvider);
                                    await storeSecureCredential('app_ai_key', keyToUse);
                                    await storeSecureCredential(`app_ai_key_${aiProvider}`, keyToUse);
                                    await storeSecureCredential(`app_ai_model_${aiProvider}`, aiModel);
                                    setHasSavedAiKey(true);
                                    setAiKey('');
                                    setAiConfigModal(false);
                                    Alert.alert('Guardado', 'Se guardó la configuración de la IA sin validar.');
                                  } catch (errSave) {
                                    Alert.alert('Error', 'No se pudo guardar la configuración.');
                                  }
                                }
                              }
                            ]
                          );
                        }
                      } catch (e: any) {
                        const errorMsg = e.message || String(e);
                        Alert.alert(
                          'Error de Conexión',
                          `[LOG DE EXCEPCIÓN DE RED]\n` +
                          `---------------------------\n` +
                          `Proveedor: ${aiProvider.toUpperCase()}\n` +
                          `Excepción: ${errorMsg}\n` +
                          `Sugerencia: Revisá tu conexión a internet o VPN.\n` +
                          `---------------------------\n\n` +
                          `¿Querés corregir la API Key o preferís guardarla de todos modos?`,
                          [
                            {
                              text: 'Cerrar',
                              style: 'cancel',
                              onPress: () => {
                                setAiConfigModal(false);
                              }
                            },
                            {
                              text: 'Corregir Key',
                              onPress: () => {}
                            },
                            {
                              text: 'Guardar de todos modos',
                              style: 'destructive',
                              onPress: async () => {
                                try {
                                  await storeSecureCredential('app_ai_provider', aiProvider);
                                  await storeSecureCredential('app_ai_key', keyToUse);
                                  await storeSecureCredential(`app_ai_key_${aiProvider}`, keyToUse);
                                  await storeSecureCredential(`app_ai_model_${aiProvider}`, aiModel);
                                  setHasSavedAiKey(true);
                                  setAiKey('');
                                  setAiConfigModal(false);
                                  Alert.alert('Guardado', 'Se guardó la configuración de la IA sin validar.');
                                } catch (errSave) {
                                  Alert.alert('Error', 'No se pudo guardar la configuración.');
                                }
                              }
                            }
                          ]
                        );
                      } finally {
                        setIsValidatingKey(false);
                      }
                    }} 
                    style={{ 
                      flex: 1, 
                      paddingVertical: 14, 
                      backgroundColor: COLORS.bunkerAccent, 
                      borderRadius: 12, 
                      alignItems: 'center',
                      opacity: isValidatingKey ? 0.7 : 1
                    }}
                  >
                    {isValidatingKey ? (
                      <ActivityIndicator size="small" color="#fff" />
                    ) : (
                      <Text style={{ color: '#fff', fontFamily: COLORS.fontFamily, fontWeight: '700' }}>Guardar</Text>
                    )}
                  </TouchableOpacity>
                </View>
              </ScrollView>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

    </>
  );

  return (
    <View style={[styles.container, { backgroundColor: COLORS.bunkerBg }]}>
      {customBackground && (
        <Image
          source={{ uri: customBackground }}
          style={StyleSheet.absoluteFillObject}
          resizeMode="cover"
        />
      )}
      <View style={[styles.container, customBackground ? { backgroundColor: hexToRgba(COLORS.bunkerBg, 0.5) } : null]}>
        <StatusBar 
          style={isDark ? 'light' : 'dark'} 
          backgroundColor={customBackground ? 'transparent' : COLORS.surface} 
          translucent={!!customBackground} 
        />
        {content}
      </View>
    </View>
  );
};

const enhance = withObservables([], () => ({
  notes: database.collections.get<NoteModel>('notes').query().observe(),
}));

const EnhancedAppContent = enhance(AppContent);

export default function App() {
  const [fontsLoaded] = useFonts({
    Inter_400Regular,
    Inter_600SemiBold,
    Roboto_400Regular,
    Roboto_700Bold,
    SpaceMono_400Regular,
  });

  if (!fontsLoaded) {
    return <ActivityIndicator size="large" style={{ flex: 1, justifyContent: 'center' }} />;
  }

  return (
    <ThemeProvider>
      <ShareIntentProvider>
        <EnhancedAppContent />
      </ShareIntentProvider>
    </ThemeProvider>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  feedContainer: { flex: 1 },
  header: { paddingHorizontal: 20, paddingTop: Platform.OS === 'android' ? 40 : 16, paddingBottom: 16, borderBottomWidth: 1 },
  headerTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  headerTitle: { fontSize: 32, fontWeight: '700', lineHeight: 40 },
  headerSubtitle: { fontSize: 14, marginTop: 4 },
  viewToggle: { width: 44, height: 44, borderRadius: 22, justifyContent: 'center', alignItems: 'center' },
  viewToggleIcon: { fontSize: 20 },
  filterContainer: { paddingVertical: 12, borderBottomWidth: 1 },
  filterScroll: { flexDirection: 'row', paddingHorizontal: 16, gap: 8 },
  filterTab: { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 20 },
  filterText: { fontSize: 14, fontWeight: '500' },
  notesList: { flex: 1 },
  notesContent: { padding: 16, paddingBottom: 100 },
  gridContainer: { flexDirection: 'row', flexWrap: 'wrap' },
  bottomSpacer: { height: 100 },
  fab: { position: 'absolute', bottom: 24, right: 24, width: 60, height: 60, borderRadius: 30, backgroundColor: '#E94560', justifyContent: 'center', alignItems: 'center', shadowColor: '#E94560', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.4, shadowRadius: 8, elevation: 8 },
  fabText: { fontSize: 32, color: '#fff', fontWeight: '300', textAlign: 'center', lineHeight: 34 },
  modalOverlay: { flex: 1 },
  modalContent: { flex: 1, padding: 24, paddingTop: 40, width: '100%' },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 },
  modalTitle: { fontSize: 24, fontWeight: '700' },
  modalClose: { fontSize: 24, padding: 4 },
  modalInput: { borderRadius: 12, padding: 16, fontSize: 18, marginBottom: 12, fontWeight: '600' },
  modalTextArea: { flex: 1, fontSize: 16, fontWeight: '400' },
  secureToggle: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12, marginTop: 'auto' },
  checkbox: { width: 24, height: 24, borderRadius: 6, borderWidth: 2, marginRight: 12, justifyContent: 'center', alignItems: 'center' },
  checkboxChecked: { backgroundColor: '#1A202C', borderColor: '#1A202C' },
  checkmark: { color: '#fff', fontSize: 14, fontWeight: 'bold' },
  secureLabel: { fontSize: 16, fontWeight: '500' },
  modalActions: { flexDirection: 'row', gap: 12, marginTop: 20, paddingBottom: 20 },
  cancelButton: { flex: 1, paddingVertical: 16, borderRadius: 12, alignItems: 'center' },
  cancelButtonText: { fontSize: 16, fontWeight: '600' },
  saveButton: { flex: 1, paddingVertical: 16, borderRadius: 12, backgroundColor: '#E94560', alignItems: 'center' },
  saveButtonText: { fontSize: 16, fontWeight: '600', color: '#fff' },
  pinModalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center', paddingHorizontal: 20 },
  pinModalContent: { width: '100%', maxWidth: 340, borderRadius: 20, padding: 24, alignItems: 'center' },
  pinModalTitle: { fontSize: 22, fontWeight: '700', marginBottom: 8 },
  pinModalSubtitle: { fontSize: 14, marginBottom: 24 },
  pinModalBoxContainer: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', width: '100%', marginBottom: 24, position: 'relative', gap: 6 },
  pinModalBox: { flex: 1, aspectRatio: 1, maxWidth: 42, borderRadius: 12, borderWidth: 1.5, justifyContent: 'center', alignItems: 'center' },
  pinModalBoxText: { fontSize: 24 },
  pinModalHiddenInput: { ...StyleSheet.absoluteFillObject, opacity: 0, fontSize: 1 },
  pinModalBiometricBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderRadius: 14, paddingVertical: 14, width: '100%', marginBottom: 20, gap: 10 },
  pinModalBiometricText: { fontSize: 15, fontWeight: '600' },
  pinModalActions: { flexDirection: 'row', gap: 12, width: '100%' },
  pinModalCancel: { flex: 1, paddingVertical: 14, borderRadius: 12, alignItems: 'center' },
  pinModalCancelText: { fontSize: 16, fontWeight: '600' },
  pinModalVerify: { flex: 1, paddingVertical: 14, borderRadius: 12, alignItems: 'center' },
  pinModalVerifyText: { fontSize: 16, fontWeight: '600', color: '#fff' },

  // Audio styles
  audioPanel: { padding: 12, borderRadius: 12, borderWidth: 1, marginBottom: 12 },
  audioRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  audioText: { fontSize: 14, fontWeight: '500' },
  pulsingDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#E94560' },
  startRecordBtn: { paddingVertical: 12, paddingHorizontal: 16, borderRadius: 8, backgroundColor: '#1A202C', alignItems: 'center' },
  startRecordBtnText: { color: '#fff', fontWeight: '600', fontSize: 14 },
  stopRecordBtn: { paddingVertical: 6, paddingHorizontal: 12, borderRadius: 6, backgroundColor: '#E94560' },
  playRecordBtn: { paddingVertical: 6, paddingHorizontal: 12, borderRadius: 6 },
  discardRecordBtn: { paddingVertical: 6, paddingHorizontal: 12, borderRadius: 6, backgroundColor: '#718096' },
  audioBtnText: { color: '#fff', fontWeight: '600', fontSize: 13 },
  discardBtnText: { color: '#fff', fontWeight: '600', fontSize: 13 },
  audioIconBtn: { width: 42, height: 42, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
  
  // Viewer player styles
  viewerPlayer: { padding: 14, borderRadius: 12, borderWidth: 1, marginBottom: 16, width: '100%' },
  viewerPlayerTitle: { fontSize: 15, fontWeight: '600', marginBottom: 8 },
  viewerPlayerControls: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  viewerPlayBtn: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, justifyContent: 'center', alignItems: 'center' },
  viewerPlayBtnText: { color: '#fff', fontWeight: '600', fontSize: 13 },
  progressContainer: { flex: 1, gap: 4 },
  progressBar: { height: 6, borderRadius: 3, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 3 },
  progressLabels: { flexDirection: 'row', justifyContent: 'space-between' },
  progressTime: { fontSize: 10 },

  // Dashboard AI Styles
  aiFab: { 
    position: 'absolute', 
    bottom: 24, 
    left: 24, 
    width: 60, 
    height: 60, 
    borderRadius: 30, 
    justifyContent: 'center', 
    alignItems: 'center', 
    shadowOffset: { width: 0, height: 4 }, 
    shadowOpacity: 0.15, 
    shadowRadius: 8, 
    elevation: 8 
  },
  aiModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 20,
  },
  aiModalContent: {
    width: '90%',
    maxWidth: 380,
    borderRadius: 24,
    padding: 24,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 16,
    elevation: 20,
  },
  aiModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 20,
  },
  aiModalIconContainer: {
    width: 48,
    height: 48,
    borderRadius: 16,
    backgroundColor: '#E94560',
    justifyContent: 'center',
    alignItems: 'center',
  },
  aiModalTitle: {
    fontSize: 20,
    fontWeight: '800',
  },
  aiModalSubtitle: {
    fontSize: 13,
    fontWeight: '500',
    marginTop: 2,
  },
  aiModalInput: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    fontSize: 15,
    height: 80,
    textAlignVertical: 'top',
  },
  aiModalMicBtn: {
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  aiModalMicBtnActive: {
    backgroundColor: '#E53E3E',
    borderColor: 'transparent',
  },
});