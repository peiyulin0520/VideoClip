import { useEffect, useState } from 'react';
import {
  getToken,
  onAuthChange,
  signIn,
  signInRedirect,
  SignInError,
  tokenRemainingMs,
} from '../storage/googleAuth';
import { toast } from '../store/uiStore';

/** 目前是不是登入 Google，以及權杖還剩幾分鐘（每 30 秒更新一次） */
export function useGoogleAuth() {
  const [, tick] = useState(0);
  useEffect(() => {
    const off = onAuthChange(() => tick((n) => n + 1));
    const id = setInterval(() => tick((n) => n + 1), 30_000);
    return () => {
      off();
      clearInterval(id);
    };
  }, []);
  return { loggedIn: !!getToken(), minutesLeft: Math.ceil(tokenRemainingMs() / 60_000) };
}

/**
 * 登入：先用彈出視窗；視窗被擋住或關掉（iPhone 主畫面 App 常見）就記下來，
 * 讓畫面顯示〔改用整頁登入〕。整頁登入會離開這一頁，回來後權杖已存好。
 */
export function useGoogleLogin(route = '#/settings') {
  const [busy, setBusy] = useState(false);
  const [popupFailed, setPopupFailed] = useState(false);
  const login = async (): Promise<boolean> => {
    setBusy(true);
    try {
      await signIn();
      setPopupFailed(false);
      toast('已登入 Google');
      return true;
    } catch (e) {
      if (e instanceof SignInError && (e.code === 'popup_failed_to_open' || e.code === 'popup_closed')) {
        setPopupFailed(true);
        toast('登入視窗沒有開成功，可以改用整頁登入');
      } else toast((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const redirect = () => {
    try {
      signInRedirect(route);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return { login, redirect, busy, popupFailed };
}
