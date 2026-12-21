import { useAppIcon } from '@hzblj/expo-app-icons';
import { Text, useColorScheme } from 'react-native';
import { Image } from '@/components/image';
import { RailHead } from '@/components/rail-head';
import { PreviewPicker } from '@/features/settings/preview-picker';
import { SettingsRail } from '@/features/settings/settings-rail';
import { toast } from '@/lib/toast';

const OPTIONS: { value: string; label: string; source: number }[] = [
  { value: 'default', label: 'Automatic', source: require('../../../assets/images/icon.png') },
  {
    value: 'crimson',
    label: 'Kiss-shot',
    source: require('../../../assets/images/app-icons/crimson.png'),
  },
  { value: 'void', label: 'Acerola', source: require('../../../assets/images/app-icons/void.png') },
  { value: 'weird', label: 'Orion', source: require('../../../assets/images/app-icons/weird.png') },
  { value: 'noel', label: 'Noël', source: require('../../../assets/images/app-icons/noel.png') },
  {
    value: 'sakura',
    label: 'Sakura',
    source: require('../../../assets/images/app-icons/sakura.png'),
  },
  {
    value: 'eclipse',
    label: 'Eclipse',
    source: require('../../../assets/images/app-icons/eclipse.png'),
  },
];
const DEFAULT_DARK_SOURCE = require('../../../assets/images/ios-icon-dark.png');

export function AppIconSection() {
  const { icon: current, isSupported, setIcon } = useAppIcon();
  const dark = useColorScheme() === 'dark';
  if (!isSupported || current == null) return null;

  const selected = Math.max(
    0,
    OPTIONS.findIndex((option) => option.value === current),
  );
  const { label, value } = OPTIONS[selected]!;

  async function select(next: string) {
    try {
      await setIcon(next);
    } catch {
      toast.error('Could not change app icon', 'Try again while Shinobu is open.');
    }
  }

  return (
    <SettingsRail.Section icon="apps-outline" title="App icon">
      <SettingsRail.Head label={`App icon, ${label}`}>
        <RailHead.Icon name="apps-outline">App icon</RailHead.Icon>
        <RailHead.Count>{label}</RailHead.Count>
      </SettingsRail.Head>
      <SettingsRail.Row>
        <PreviewPicker
          label="App icon"
          onSelect={(next) => void select(next)}
          initialScrollIndex={selected}
          value={value}
        >
          {OPTIONS.map((option) => (
            <PreviewPicker.Option key={option.value} value={option.value}>
              <PreviewPicker.Preview className="bg-surface shadow-md">
                <Image
                  className="aspect-square w-full"
                  source={dark && option.value === 'default' ? DEFAULT_DARK_SOURCE : option.source}
                  transition={0}
                />
              </PreviewPicker.Preview>
              <PreviewPicker.Label>{option.label}</PreviewPicker.Label>
            </PreviewPicker.Option>
          ))}
        </PreviewPicker>
      </SettingsRail.Row>
      {process.env.EXPO_OS === 'android' && (
        <SettingsRail.Row>
          <Text className="flex-1 font-sans text-xs text-muted">
            The icon changes when you leave the app.
          </Text>
        </SettingsRail.Row>
      )}
    </SettingsRail.Section>
  );
}
