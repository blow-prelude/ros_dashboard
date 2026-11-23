import { DataSourceProvider } from '@/data/DataSourceContext';
import type { RobotDataSource } from '@/data/contracts';
import { AppShell } from '@/app/AppShell';

export interface AppProps {
  /** Allows injecting a custom RobotDataSource in tests or Phase 2 Live mode */
  dataSource?: RobotDataSource;
}

export function App({ dataSource }: AppProps) {
  return (
    <DataSourceProvider source={dataSource}>
      <AppShell />
    </DataSourceProvider>
  );
}

export default App;
