import React from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  Pressable,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
} from 'react-native';
import { BlurView } from 'expo-blur';
import { MaterialIcons } from '@expo/vector-icons';
import { useTheme } from '../theme/ThemeContext';

export type ReminderFeedbackType = 'scheduled' | 'deleted' | 'warning' | 'permission';

export interface ReminderFeedbackState {
  type: ReminderFeedbackType;
  title: string;
  message?: string;
  scheduledDate?: Date;
  noteTitle?: string;
  isSecure?: boolean;
  syncedToCalendar?: boolean;
}

interface ReminderFeedbackModalProps {
  feedback: ReminderFeedbackState | null;
  onClose: () => void;
}

const WEEKDAYS_ES = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const MONTHS_ES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

export function formatReminderDateLabel(date: Date, now: Date = new Date()): string {
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const startOfNow = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diffDays = Math.round((startOfDate - startOfNow) / (1000 * 60 * 60 * 24));

  const dayNum = date.getDate();
  const monthLabel = MONTHS_ES[date.getMonth()] || '';
  const yearLabel = date.getFullYear();

  if (diffDays === 0) {
    return `Hoy, ${dayNum} ${monthLabel} ${yearLabel}`;
  }
  if (diffDays === 1) {
    return `Mañana, ${dayNum} ${monthLabel} ${yearLabel}`;
  }
  const weekday = WEEKDAYS_ES[date.getDay()] || '';
  return `${weekday}, ${dayNum} ${monthLabel} ${yearLabel}`;
}

export function formatReminderTimeLabel(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm} hs`;
}

export const ReminderFeedbackModal: React.FC<ReminderFeedbackModalProps> = ({
  feedback,
  onClose,
}) => {
  const { COLORS, isDark } = useTheme();

  if (!feedback) {
    return null;
  }

  const accentConfig: Record<
    ReminderFeedbackType,
    {
      icon: keyof typeof MaterialIcons.glyphMap;
      color: string;
      haloBg: string;
      haloBorder: string;
      buttonLabel: string;
    }
  > = {
    scheduled: {
      icon: 'notifications-active',
      color: COLORS.bunkerAccent,
      haloBg: `${COLORS.bunkerAccent}20`,
      haloBorder: `${COLORS.bunkerAccent}55`,
      buttonLabel: 'Entendido',
    },
    deleted: {
      icon: 'notifications-off',
      color: '#EF4444',
      haloBg: 'rgba(239, 68, 68, 0.14)',
      haloBorder: 'rgba(239, 68, 68, 0.38)',
      buttonLabel: 'Cerrar',
    },
    warning: {
      icon: 'schedule',
      color: '#F59E0B',
      haloBg: 'rgba(245, 158, 11, 0.15)',
      haloBorder: 'rgba(245, 158, 11, 0.42)',
      buttonLabel: 'Entendido',
    },
    permission: {
      icon: 'notifications-paused',
      color: COLORS.bunkerAccent,
      haloBg: `${COLORS.bunkerAccent}20`,
      haloBorder: `${COLORS.bunkerAccent}55`,
      buttonLabel: 'Entendido',
    },
  };

  const visual = accentConfig[feedback.type];
  const hasScheduledDate = !!feedback.scheduledDate;
  const hasMessage = !!(feedback.message && feedback.message.trim().length > 0);
  const hasNoteTitle = !!(feedback.noteTitle && feedback.noteTitle.trim().length > 0);

  return (
    <Modal
      visible={true}
      transparent={true}
      animationType="fade"
      statusBarTranslucent={true}
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.flexContainer}
      >
        <View style={styles.overlayCenter}>
          <BlurView
            intensity={Platform.OS === 'ios' ? 35 : 70}
            tint={isDark ? 'dark' : 'dark'}
            style={[
              StyleSheet.absoluteFillObject,
              Platform.OS === 'web'
                ? ({ backdropFilter: 'blur(16px)', WebkitBackdropFilter: 'blur(16px)' } as any)
                : null,
            ]}
          />
          <Pressable
            testID="reminder-feedback-backdrop"
            style={[StyleSheet.absoluteFillObject, styles.dimScrim]}
            onPress={onClose}
          />

          <View
            testID="reminder-feedback-card"
            style={[
              styles.card,
              {
                backgroundColor: COLORS.surface,
                borderColor: COLORS.border,
              },
            ]}
          >
            <ScrollView
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.scrollContent}
            >
              {/* Halo de ícono */}
              <View
                style={[
                  styles.iconHalo,
                  {
                    backgroundColor: visual.haloBg,
                    borderColor: visual.haloBorder,
                  },
                ]}
              >
                <MaterialIcons name={visual.icon} size={32} color={visual.color} />
              </View>

              {/* Título */}
              <Text
                style={[
                  styles.title,
                  {
                    color: COLORS.text,
                    fontFamily: COLORS.fontFamily,
                  },
                ]}
              >
                {feedback.title}
              </Text>

              {/* Subtítulo / Mensaje */}
              {hasMessage && (
                <Text
                  style={[
                    styles.message,
                    {
                      color: COLORS.textSecondary || COLORS.textMuted,
                      fontFamily: COLORS.fontFamily,
                    },
                  ]}
                >
                  {feedback.message}
                </Text>
              )}

              {/* Tarjeta resumen de fecha y hora cuando se programó */}
              {hasScheduledDate && feedback.scheduledDate && (
                <View
                  style={[
                    styles.scheduleSummaryBox,
                    {
                      backgroundColor: COLORS.bunkerBg,
                      borderColor: COLORS.border,
                    },
                  ]}
                >
                  {hasNoteTitle && (
                    <View
                      style={[
                        styles.noteTitleRow,
                        { borderBottomColor: COLORS.border },
                      ]}
                    >
                      <MaterialIcons name="description" size={16} color={COLORS.textMuted} />
                      <Text
                        numberOfLines={1}
                        ellipsizeMode="tail"
                        style={[
                          styles.noteTitleText,
                          {
                            color: COLORS.text,
                            fontFamily: COLORS.fontFamily,
                          },
                        ]}
                      >
                        {feedback.noteTitle}
                      </Text>
                    </View>
                  )}

                  <View style={styles.scheduleRow}>
                    <View style={styles.scheduleMetric}>
                      <MaterialIcons name="event" size={18} color={COLORS.bunkerAccent} />
                      <Text
                        style={[
                          styles.schedulePrimaryText,
                          {
                            color: COLORS.text,
                            fontFamily: COLORS.fontFamily,
                          },
                        ]}
                      >
                        {formatReminderDateLabel(feedback.scheduledDate)}
                      </Text>
                    </View>

                    <View
                      style={[
                        styles.timePill,
                        {
                          backgroundColor: `${COLORS.bunkerAccent}20`,
                          borderColor: `${COLORS.bunkerAccent}50`,
                        },
                      ]}
                    >
                      <MaterialIcons name="access-time" size={14} color={COLORS.bunkerAccent} />
                      <Text
                        style={[
                          styles.timePillText,
                          {
                            color: COLORS.bunkerAccent,
                            fontFamily: COLORS.fontFamily,
                          },
                        ]}
                      >
                        {formatReminderTimeLabel(feedback.scheduledDate)}
                      </Text>
                    </View>
                  </View>

                  {(!!feedback.syncedToCalendar || !!feedback.isSecure) && (
                    <View style={styles.badgesContainer}>
                      {!!feedback.syncedToCalendar && (
                        <View
                          style={[
                            styles.badgePill,
                            {
                              backgroundColor: isDark
                                ? 'rgba(16, 185, 129, 0.14)'
                                : 'rgba(16, 185, 129, 0.1)',
                            },
                          ]}
                        >
                          <MaterialIcons name="event-available" size={13} color="#10B981" />
                          <Text
                            style={[
                              styles.badgeText,
                              { color: '#10B981', fontFamily: COLORS.fontFamily },
                            ]}
                          >
                            Sincronizado con calendario
                          </Text>
                        </View>
                      )}

                      {!!feedback.isSecure && (
                        <View
                          style={[
                            styles.badgePill,
                            {
                              backgroundColor: isDark
                                ? 'rgba(233, 69, 96, 0.14)'
                                : 'rgba(233, 69, 96, 0.09)',
                            },
                          ]}
                        >
                          <MaterialIcons name="lock" size={13} color={COLORS.bunkerAccent} />
                          <Text
                            style={[
                              styles.badgeText,
                              { color: COLORS.bunkerAccent, fontFamily: COLORS.fontFamily },
                            ]}
                          >
                            Contenido oculto en la notificación
                          </Text>
                        </View>
                      )}
                    </View>
                  )}
                </View>
              )}

              {/* Botón principal */}
              <TouchableOpacity
                testID="reminder-feedback-confirm-button"
                activeOpacity={0.85}
                onPress={onClose}
                style={[
                  styles.confirmButton,
                  {
                    backgroundColor: COLORS.bunkerAccent,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.confirmButtonText,
                    { fontFamily: COLORS.fontFamily },
                  ]}
                >
                  {visual.buttonLabel}
                </Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  flexContainer: {
    flex: 1,
  },
  overlayCenter: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 24,
  },
  dimScrim: {
    backgroundColor: 'rgba(0, 0, 0, 0.58)',
  },
  card: {
    width: '100%',
    maxWidth: 360,
    maxHeight: '88%',
    borderRadius: 24,
    borderWidth: 1,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.28,
    shadowRadius: 24,
    elevation: 14,
  },
  scrollContent: {
    padding: 24,
    alignItems: 'center',
  },
  iconHalo: {
    width: 64,
    height: 64,
    borderRadius: 32,
    borderWidth: 1.5,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 16,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 8,
  },
  message: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
    marginBottom: 20,
  },
  scheduleSummaryBox: {
    width: '100%',
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    marginTop: 6,
    marginBottom: 20,
    gap: 12,
  },
  noteTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingBottom: 10,
    borderBottomWidth: 1,
  },
  noteTitleText: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
  },
  scheduleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  scheduleMetric: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
  },
  schedulePrimaryText: {
    fontSize: 14,
    fontWeight: '600',
  },
  timePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
    borderWidth: 1,
  },
  timePillText: {
    fontSize: 13,
    fontWeight: '700',
  },
  badgesContainer: {
    gap: 6,
    paddingTop: 2,
  },
  badgePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
  },
  badgeText: {
    fontSize: 12,
    fontWeight: '600',
  },
  confirmButton: {
    width: '100%',
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
});
