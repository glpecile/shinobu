import { Text } from 'react-native';

/** The page's `h1` on web, for a screen with no visible title. */
export function HiddenHeading({ children }: { children: string }) {
  return process.env.EXPO_OS === 'web' ? (
    <Text aria-level={1} className="sr-only" role="heading">
      {children}
    </Text>
  ) : null;
}
