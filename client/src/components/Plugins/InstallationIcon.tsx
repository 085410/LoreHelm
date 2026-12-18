import { usePluginMarketDetail } from '~/data-provider/Plugins/queries';
import PluginIcon from './Icon';

export default function InstallationIcon({ externalId }: { externalId: string }) {
  const { data } = usePluginMarketDetail(externalId);
  return <PluginIcon url={data?.item.iconUrl} category={data?.item.category} />;
}
