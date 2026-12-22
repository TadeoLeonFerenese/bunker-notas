import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import { ThemeProvider } from '../../src/theme/ThemeContext';
import {
  ReminderFeedbackModal,
  ReminderFeedbackState,
  formatReminderDateLabel,
  formatReminderTimeLabel,
} from '../../src/notes/ReminderFeedbackModal';

describe('ReminderFeedbackModal', () => {
  const renderModal = (
    feedback: ReminderFeedbackState | null,
    onClose = jest.fn()
  ) =>
    render(
      <ThemeProvider>
        <ReminderFeedbackModal feedback={feedback} onClose={onClose} />
      </ThemeProvider>
    );

  it('no renderiza contenido cuando feedback es null', () => {
    const { queryByTestId } = renderModal(null);
    expect(queryByTestId('reminder-feedback-card')).toBeNull();
  });

  it('muestra la tarjeta estilizada con fecha, hora, título de nota y badges cuando se programa un recordatorio', () => {
    const onClose = jest.fn();
    const targetDate = new Date(2026, 11, 22, 14, 5, 0); // 22 dic 2026 14:05

    const { getByTestId, getByText } = renderModal(
      {
        type: 'scheduled',
        title: '¡Recordatorio programado!',
        scheduledDate: targetDate,
        noteTitle: 'Rutina gym de 3 dias',
        isSecure: true,
        syncedToCalendar: true,
      },
      onClose
    );

    expect(getByTestId('reminder-feedback-card')).toBeTruthy();
    expect(getByText('¡Recordatorio programado!')).toBeTruthy();
    expect(getByText('Rutina gym de 3 dias')).toBeTruthy();
    expect(getByText('14:05 hs')).toBeTruthy();
    expect(getByText('Sincronizado con calendario')).toBeTruthy();
    expect(getByText('Contenido oculto en la notificación')).toBeTruthy();

    fireEvent.press(getByTestId('reminder-feedback-confirm-button'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('muestra el estado de recordatorio eliminado correctamente', () => {
    const onClose = jest.fn();
    const { getByText, getByTestId } = renderModal(
      {
        type: 'deleted',
        title: 'Recordatorio eliminado',
        message: 'Ya no recibirás alertas ni avisos de calendario para esta nota.',
      },
      onClose
    );

    expect(getByText('Recordatorio eliminado')).toBeTruthy();
    expect(getByText('Ya no recibirás alertas ni avisos de calendario para esta nota.')).toBeTruthy();
    fireEvent.press(getByTestId('reminder-feedback-confirm-button'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('muestra advertencia y permiso denegado con su mensaje accionable', () => {
    const { getByText, rerender } = renderModal({
      type: 'warning',
      title: 'Hora pasada',
      message: 'No podés seleccionar una hora que ya pasó hoy.',
    });

    expect(getByText('Hora pasada')).toBeTruthy();
    expect(getByText('No podés seleccionar una hora que ya pasó hoy.')).toBeTruthy();

    rerender(
      <ThemeProvider>
        <ReminderFeedbackModal
          feedback={{
            type: 'permission',
            title: 'Permiso requerido',
            message: 'Activá las notificaciones y alarmas exactas en los ajustes.',
          }}
          onClose={jest.fn()}
        />
      </ThemeProvider>
    );

    expect(getByText('Permiso requerido')).toBeTruthy();
    expect(getByText('Activá las notificaciones y alarmas exactas en los ajustes.')).toBeTruthy();
  });

  it('formatea "Hoy", "Mañana" y horas de 2 dígitos correctamente', () => {
    const baseNow = new Date(2026, 11, 22, 10, 0, 0);
    const sameDay = new Date(2026, 11, 22, 18, 30, 0);
    const nextDay = new Date(2026, 11, 23, 9, 5, 0);
    const later = new Date(2026, 11, 28, 7, 0, 0);

    expect(formatReminderDateLabel(sameDay, baseNow)).toContain('Hoy');
    expect(formatReminderDateLabel(nextDay, baseNow)).toContain('Mañana');
    expect(formatReminderDateLabel(later, baseNow)).toContain('28');
    expect(formatReminderTimeLabel(nextDay)).toBe('09:05 hs');
  });
});
