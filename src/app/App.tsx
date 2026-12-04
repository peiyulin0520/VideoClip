import { useEffect } from 'react';
import { HashRouter, Route, Routes } from 'react-router-dom';
import { initFonts } from '../fonts/fontStore';
import { setupCloudAuto } from '../storage/cloudBackup';
import { patchBackup, useApp } from '../store/appStore';
import { Toasts } from '../ui/Toasts';
import { UpdateBanner } from '../ui/UpdateBanner';
import { Editor } from './pages/Editor';
import { Home } from './pages/Home';
import { Settings } from './pages/Settings';
import { Welcome } from './Welcome';
import { useAppHeight } from './useAppHeight';
import { Placeholder } from './pages/Placeholder';

// HashRouter：GitHub Pages 是子路徑（/VideoClip/），用 #/ 路由才不會 404。
export function App() {
  const loaded = useApp((s) => s.loaded);
  const onboarded = useApp((s) => s.state.onboarded);
  useAppHeight();
  useEffect(() => {
    void useApp.getState().init();
    void initFonts();
    // 雲端自動備份：專案存檔後排程（只在選了 Google 雲端、開啟自動備份時才會做事）
    return setupCloudAuto({
      get: () => {
        const b = useApp.getState().state.backup;
        return {
          on: b.mode === 'cloud' && b.cloudAuto !== false,
          media: b.cloudMedia !== false,
          rootId: b.driveFolderId,
        };
      },
      onRoot: (id, name) => void patchBackup({ driveFolderId: id, driveFolderName: name }),
      onDone: (at) => void patchBackup({ lastCloudBackup: at }),
    });
  }, []);
  return (
    <HashRouter>
      <Toasts />
      <UpdateBanner />
      {loaded && !onboarded && <Welcome />}
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/p/:projectId" element={<Editor />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="*" element={<Placeholder title="找不到頁面" note="" />} />
      </Routes>
    </HashRouter>
  );
}
