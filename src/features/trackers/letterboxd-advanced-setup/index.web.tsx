import { Text, View } from 'react-native';

import { Button } from '@/components/button';
import { Collapsible } from '@/components/collapsible';
import { Steps } from '@/components/steps';
import { installLetterboxdScript } from '@/lib/install-letterboxd-script';
import { openExternalUrl } from '@/lib/open-external-url';
import { TAMPERMONKEY_URL } from '@/lib/providers/external-urls';
import { LETTERBOXD_SIGN_IN_URL } from '@/lib/providers/letterboxd/config';
import {
  useLetterboxdUserscript,
  useLetterboxdUserscriptUntrusted,
} from '@/lib/providers/letterboxd/userscript-bridge';

export function LetterboxdAdvancedSetup() {
  const detected = useLetterboxdUserscript();
  const watchlistDetected = useLetterboxdUserscript('watchlist');
  const removalDetected = useLetterboxdUserscript('watchlist-remove');
  const readDetected = useLetterboxdUserscript('read');
  const untrusted = useLetterboxdUserscriptUntrusted();

  return (
    <View className="mt-5">
      <Collapsible>
        <Collapsible.Title>Advanced setup: web script</Collapsible.Title>
        <Collapsible.Content>
          <View className="gap-4">
            <Text className="text-muted font-sans text-sm">
              Experimental and optional. Log films, change your watchlist, and see your lists and
              tags using Tampermonkey. Writes use your signed-in Letterboxd browser session. Your
              cookies stay in Letterboxd. This is not an official API integration.
            </Text>
            <Text
              accessibilityLiveRegion="polite"
              className="text-foreground font-sans-semibold text-sm"
            >
              {readDetected
                ? 'Script detected: logs, watchlist changes, lists and tags'
                : removalDetected
                  ? 'Older script detected: update for lists and tags'
                  : untrusted
                    ? 'Script detected: update it, then choose “Trust this Shinobu dev server” from its Tampermonkey menu on this tab'
                    : watchlistDetected
                      ? 'Older script detected: update for watchlist removals'
                      : detected
                        ? 'Older script detected: update for watchlist changes'
                        : 'Script not detected in this tab'}
            </Text>
            <Steps>
              <Steps.Item>
                <Text className="text-muted font-sans text-sm">
                  Install Tampermonkey in this browser. Enable userscript execution if your browser
                  asks for it.
                </Text>
                <Button
                  icon={<Button.Icon name="open-outline" />}
                  label="Get Tampermonkey"
                  onPress={() => void openExternalUrl(TAMPERMONKEY_URL)}
                  size="sm"
                  variant="quiet"
                />
              </Steps.Item>
              <Steps.Item>
                <Text className="text-muted font-sans text-sm">
                  Install or update the Shinobu script and allow it on Shinobu and Letterboxd. If
                  the link shows source code, paste it into a new Tampermonkey script and save. Then
                  reload this Shinobu tab.
                </Text>
                <Button
                  icon={<Button.Icon name="open-outline" />}
                  label="Install Letterboxd script"
                  onPress={installLetterboxdScript}
                  size="sm"
                  variant="quiet"
                />
              </Steps.Item>
              <Steps.Item>
                <Text className="text-muted font-sans text-sm">
                  Sign into Letterboxd as the same username connected here. Once the script is
                  detected, select Letterboxd under Write to and use Mark as watched, Add to
                  watchlist, or Remove from watchlist as usual.
                </Text>
                <Button
                  icon={<Button.Icon name="open-outline" />}
                  label="Sign into Letterboxd"
                  onPress={() => void openExternalUrl(LETTERBOXD_SIGN_IN_URL)}
                  size="sm"
                  variant="quiet"
                />
              </Steps.Item>
            </Steps>
            <Text className="text-muted font-sans text-sm">
              Each write opens a Letterboxd tab. If it stays open or does not return you here,
              switch back to your original Shinobu tab to see the result. If the result is
              uncertain, check Letterboxd before retrying.
            </Text>
            <Text className="text-muted font-sans text-sm">
              Without the script, Shinobu keeps the manual links. You can disable the script in
              Tampermonkey and reload Shinobu to return to that mode.
            </Text>
          </View>
        </Collapsible.Content>
      </Collapsible>
    </View>
  );
}
