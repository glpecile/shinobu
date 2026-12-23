import { Presets } from 'react-native-pulsar';

/** Worklets: call them from Reanimated/gesture worklets or JS. */
export const haptics = {
  confirm: () => {
    'worklet';
    Presets.System.impactLight();
  },
  destructive: () => {
    'worklet';
    Presets.System.impactMedium();
  },
  success: () => {
    'worklet';
    Presets.System.notificationSuccess();
  },
  error: () => {
    'worklet';
    Presets.System.notificationError();
  },
  selection: () => {
    'worklet';
    Presets.System.selection();
  },
};
