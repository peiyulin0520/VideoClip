import { create } from 'zustand';

/** 雲端備份的目前狀態（給設定頁、首頁提示用；不存檔） */
type CloudStatus = {
  running: boolean;
  /** 進行中的說明，例如「上傳 2/5 個素材 37%」 */
  text: string;
  /** 最後一次失敗的原因（成功後清掉） */
  error: string | null;
  /** 因為登入過期而暫停 */
  needLogin: boolean;
  set: (p: Partial<Omit<CloudStatus, 'set'>>) => void;
};

export const useCloud = create<CloudStatus>((set) => ({
  running: false,
  text: '',
  error: null,
  needLogin: false,
  set: (p) => set(p),
}));
