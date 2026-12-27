// v2 drawer-content/version.tsx:24-131: the version trigger and Application and Server sections.
// Omit {platform} Version (web repeats appVersion; no separate native build number)
// and Licence and Release notes (WCPOS-specific).
import { useState, type JSX } from 'react';
import { Platform, Pressable, View } from 'react-native';
import { Dialog, DialogContent, DialogHeader, DialogTitle, IconButton, Text, XIcon } from '@tallyui/components';
import type { TallyConnector } from '@tallyui/core';
import { useRequestContext } from '../lib/auth/request-context';
import { useSession } from '../lib/auth/session-context';
import { useCatalogue } from '../lib/catalogue/catalogue-context';
import { useSiteInfo } from '../lib/health/use-site-info';
import { SOFTWARE_NAME, SOFTWARE_VERSION } from '../lib/software';

// v2's caption rank: packages/components/src/text/ladder.ts.
const CAPTION = 'text-xs font-medium uppercase tracking-wide text-muted-foreground';
const PLATFORM_LABEL: Partial<Record<string, string>> = { ios: 'iOS', android: 'Android', web: 'Web' };

function InfoRow({ testID, label, value }: { testID: string; label: string; value: string }) {
  return <View testID={testID} className="flex-row justify-between gap-4"><Text className="text-muted-foreground">{label}</Text><Text className="font-mono">{value}</Text></View>;
}

function ServerVersions({ connector }: { connector: TallyConnector }) {
  const { session } = useSession();
  const info = useSiteInfo(useRequestContext(connector, session), Boolean(session));
  if (!info || !(info.wcposPro || info.wcpos || info.woocommerce || info.wordpress)) return null;
  return <View testID="about-dialog-server" className="gap-1">
    <Text className={CAPTION}>Server</Text>
    {info.wcposPro
      ? <InfoRow testID="about-dialog-wcpos-pro" label="WCPOS Pro plugin" value={info.wcposPro} />
      : info.wcpos && <InfoRow testID="about-dialog-wcpos" label="WCPOS plugin" value={info.wcpos} />}
    {info.woocommerce && <InfoRow testID="about-dialog-woocommerce" label="WooCommerce" value={info.woocommerce} />}
    {info.wordpress && <InfoRow testID="about-dialog-wordpress" label="WordPress" value={info.wordpress} />}
  </View>;
}

export function VersionAbout({ presentation }: { presentation: 'rail' | 'front' }): JSX.Element {
  const [open, setOpen] = useState(false);
  const { catalogue } = useCatalogue();
  return <>
    <Pressable testID="drawer-version-button" role="button" onPress={() => setOpen(true)}>
      {presentation === 'rail'
        ? <Text testID="drawer-version" className="py-2 text-center text-xs text-rail-foreground opacity-50">{`v ${SOFTWARE_VERSION}`}</Text>
        : <Text testID="drawer-version" className="px-3 py-2 text-xs text-rail-foreground opacity-50">{`Version ${SOFTWARE_VERSION}`}</Text>}
    </Pressable>
    {open && <Dialog open onOpenChange={setOpen}>
      <DialogContent testID="about-dialog" className="w-80 max-w-full p-4">
        <DialogHeader className="pr-10"><DialogTitle testID="about-dialog-title" className="leading-snug">{`About ${SOFTWARE_NAME}`}</DialogTitle></DialogHeader>
        <View testID="about-dialog-application" className="gap-1">
          <Text className={CAPTION}>Application</Text>
          <InfoRow testID="about-dialog-app-version" label="App Version" value={SOFTWARE_VERSION} />
          <InfoRow testID="about-dialog-platform" label="Platform" value={PLATFORM_LABEL[Platform.OS] ?? Platform.OS} />
        </View>
        {catalogue && <ServerVersions connector={catalogue.connector} />}
        <View className="absolute right-1 top-1">
          <IconButton variant="ghost" className="h-11 w-11" testID="about-dialog-close" accessibilityLabel="Close" onPress={() => setOpen(false)}><XIcon size={18} /></IconButton>
        </View>
      </DialogContent>
    </Dialog>}
  </>;
}
