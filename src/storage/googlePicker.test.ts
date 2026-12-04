import { expireToken, storeToken } from './googleAuth';
import { AuthExpiredError } from './drive';
import { pickFolder } from './googlePicker';

type CB = (d: { action: string; docs?: { id: string; name: string }[] }) => void;

function installFakePicker(answer: Parameters<CB>[0]) {
  const calls: string[] = [];
  class View {
    setSelectFolderEnabled() {
      return this;
    }
    setIncludeFolders() {
      return this;
    }
    setMimeTypes(m: string) {
      calls.push(`mime:${m}`);
      return this;
    }
    setParent(id: string) {
      calls.push(`parent:${id}`);
      return this;
    }
  }
  class Builder {
    cb: CB = () => {};
    addView() {
      return this;
    }
    setOAuthToken(t: string) {
      calls.push(`token:${t}`);
      return this;
    }
    setDeveloperKey(k: string) {
      calls.push(`key:${k.slice(0, 4)}`);
      return this;
    }
    setAppId(a: string) {
      calls.push(`app:${a}`);
      return this;
    }
    setOrigin() {
      return this;
    }
    setTitle() {
      return this;
    }
    setLocale() {
      return this;
    }
    setCallback(f: CB) {
      this.cb = f;
      return this;
    }
    build() {
      return { setVisible: () => this.cb(answer) };
    }
  }
  (window as unknown as { google: unknown }).google = {
    picker: { DocsView: View, PickerBuilder: Builder, ViewId: { FOLDERS: 'FOLDERS' } },
  };
  return calls;
}

describe('資料夾選擇器', () => {
  afterEach(() => {
    expireToken();
    delete (window as unknown as { google?: unknown }).google;
  });

  it('選了資料夾：回傳 id 與名稱，並帶上權杖、金鑰、App ID、起始資料夾', async () => {
    storeToken('tok', 3600);
    const calls = installFakePicker({ action: 'picked', docs: [{ id: 'F1', name: '旅行備份' }] });
    expect(await pickFolder('PARENT')).toEqual({ id: 'F1', name: '旅行備份' });
    expect(calls).toEqual(
      expect.arrayContaining([
        'token:tok',
        'app:1095052172580',
        'parent:PARENT',
        'mime:application/vnd.google-apps.folder',
      ]),
    );
  });

  it('按取消回傳 null；沒登入丟 AuthExpiredError', async () => {
    storeToken('tok', 3600);
    installFakePicker({ action: 'cancel' });
    expect(await pickFolder()).toBeNull();
    expireToken();
    await expect(pickFolder()).rejects.toBeInstanceOf(AuthExpiredError);
  });
});
