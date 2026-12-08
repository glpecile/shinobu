import { KeyboardAwareScrollView as ControllerKeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { withUniwind } from '@/lib/with-uniwind';

/** Wrapped in `withUniwind` because `className` on raw third-party components is dropped on native. */
export const KeyboardAwareScrollView = withUniwind(ControllerKeyboardAwareScrollView);
