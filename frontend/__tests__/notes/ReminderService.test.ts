import { ReminderService } from '../../src/notes/ReminderService';
import * as Notifications from 'expo-notifications';
import * as Calendar from 'expo-calendar';

describe('ReminderService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('Should request notification permissions successfully', async () => {
    const granted = await ReminderService.requestNotificationPermissions();
    expect(granted).toBe(true);
    expect(Notifications.getPermissionsAsync).toHaveBeenCalled();
  });

  it('Should request calendar permissions successfully', async () => {
    const granted = await ReminderService.requestCalendarPermissions();
    expect(granted).toBe(true);
    expect(Calendar.getCalendarPermissionsAsync).toHaveBeenCalled();
  });

  it('Should schedule a local notification and calendar event', async () => {
    const triggerDate = new Date(Date.now() + 60000);
    const result = await ReminderService.scheduleReminder(
      'note-123',
      'Test Title',
      'Test Body',
      triggerDate,
      true
    );

    expect(result.notificationId).toBe('mock-notification-id');
    expect(result.calendarEventId).toBe('mock-event-id');
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        identifier: 'note-123',
        content: expect.objectContaining({
          title: 'Test Title',
          body: 'Test Body',
        }),
      })
    );
  });

  it('Should setup Android notification channel with high priority', async () => {
    const { Platform } = require('react-native');
    const originalOS = Platform.OS;
    Platform.OS = 'android';

    await ReminderService.setupNotificationChannel();

    expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledWith(
      'bunker_reminders',
      expect.objectContaining({
        name: 'Recordatorios de Búnker',
        importance: Notifications.AndroidImportance.MAX,
      })
    );

    Platform.OS = originalOS;
  });

  it('Should cancel notification and calendar events', async () => {
    await ReminderService.clearAllReminders('note-123', 'event-456');
    expect(Notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith('note-123');
    expect(Calendar.deleteEventAsync).toHaveBeenCalledWith('event-456');
  });

  it('Should set MAX priority on notification content and use local device timeZone (never hardcoded GMT) for calendar events', async () => {
    const triggerDate = new Date(Date.now() + 120000);
    await ReminderService.scheduleReminder(
      'note-tz',
      'Pagar luz',
      'Recordatorio',
      triggerDate,
      true
    );

    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.objectContaining({
          priority: Notifications.AndroidNotificationPriority.MAX,
        }),
      })
    );

    const calCall = (Calendar.createEventAsync as jest.Mock).mock.calls[0][1];
    expect(calCall.timeZone).not.toBe('GMT');
    expect(typeof calCall.timeZone).toBe('string');
    expect(calCall.timeZone.length).toBeGreaterThan(0);
  });

  it('Should return permissionDenied=true when notification permission is denied', async () => {
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValueOnce({ status: 'denied' });
    (Notifications.requestPermissionsAsync as jest.Mock).mockResolvedValueOnce({ status: 'denied' });

    const res = await ReminderService.scheduleReminder(
      'note-denied',
      'Sin permiso',
      'Body',
      new Date(Date.now() + 60000),
      false
    );

    expect(res.notificationId).toBeNull();
    expect(res.permissionDenied).toBe(true);
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  it('app.json should declare expo-notifications plugin and Android exact alarm permissions', () => {
    const appJson = require('../../app.json');
    const perms: string[] = appJson.expo.android.permissions || [];
    expect(perms).toContain('android.permission.POST_NOTIFICATIONS');
    expect(perms).toContain('android.permission.USE_EXACT_ALARM');
    expect(perms).toContain('android.permission.SCHEDULE_EXACT_ALARM');
    expect(perms).toContain('android.permission.RECEIVE_BOOT_COMPLETED');

    const plugins: any[] = appJson.expo.plugins || [];
    const hasNotifPlugin = plugins.some(p => p === 'expo-notifications' || (Array.isArray(p) && p[0] === 'expo-notifications'));
    expect(hasNotifPlugin).toBe(true);
  });
});
