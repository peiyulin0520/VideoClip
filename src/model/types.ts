// 資料模型（見 docs/PLAN.md §2.5）。Phase 1 只有主軌的影片/照片片段；
// 其他軌道與物件種類（文字、貼圖、繪畫、調整）在之後的 Phase 加進 Track.kind / Item 聯集。

export type Aspect = '9:16' | '16:9' | '1:1' | '3:4' | '4:3';

export type Asset = {
  id: string;
  kind: 'video' | 'image' | 'audio';
  name: string;
  mime: string;
  size: number; // bytes
  duration: number; // 秒；照片為 0
  width: number;
  height: number;
  hasAudio: boolean;
  /** 貼圖（內建貼圖、GIPHY、我的貼圖）加進專案時記下來：時間軸上自成一類「貼圖」，放在貼圖軌 */
  origin?: 'sticker' | 'color';
  /** 色塊素材（origin==='color'）：純色照片，版型格子裡穿插用的色塊；不列在素材庫 */
  color?: string;
  /** 小縮圖（JPEG dataURL），沿著素材時間平均取樣，用於時間軸與專案封面 */
  thumbs: string[];
  /** 縮圖已經補滿（每 2 秒一張）；沒有這個欄位的舊素材會在背景補（見 engine/thumbs.ts） */
  thumbsFull?: boolean;
  /** 音樂素材：音量波形，每 0.1 秒一個值（0–100），給時間軸畫波形用 */
  wave?: number[];
  /** 會動的圖片（GIF／動態 WebP，例如 GIPHY 貼圖）：格數與一圈的長度（秒）；沒有＝一般照片 */
  anim?: { frames: number; duration: number };
  /** 影片的編碼（'avc'、'hevc'、'vp9'…）與是不是 HDR；匯入時讀容器得到，舊專案沒有 */
  codec?: string;
  hdr?: boolean;
  /**
   * 預覽用的輕量影片（H.264、長邊 960、SDR）：播放用它，匯出用原檔。
   * none＝原檔夠輕不需要；pending＝製作中；ready＝可用；failed＝做不出來（照用原檔）
   */
  proxy?: { status: 'none' | 'pending' | 'ready' | 'failed'; mime?: string; width?: number; height?: number };
  /** 只放在記憶體（手機存不下）：關掉網頁後素材會遺失，要重新匯入 */
  unsaved?: boolean;
};

export type Transform = { x: number; y: number; scale: number; rotation: number; opacity: number };

export type BlendMode = 'normal' | 'multiply' | 'screen' | 'overlay' | 'add';
export type Outline = { color: string; width: number }; // width：以 1080 寬畫面為基準的 px
/** 裁切：各邊切掉的比例 0–0.9 */
export type Crop = { l: number; t: number; r: number; b: number };
/** 裁切的一筆筆刷（keep＝留下）或橡皮擦（erase＝去掉）；座標、粗細都是「整張原始畫面」的比例 0–1（w 佔畫面寬） */
export type CropStroke = { mode: 'keep' | 'erase'; w: number; pts: [number, number][] };

export type ItemBase = {
  id: string;
  /** 使用者自己取的名字（時間軸片段、圖層清單上顯示）；沒有＝用預設名稱 */
  label?: string;
  start: number; // 時間軸位置（秒）。所有軌道都是自由擺放（2026-11-12 起沒有磁吸的主軌）
  duration: number; // 時間軸上的長度（秒）
  /** x、y：中心點，佔畫面寬/高的比例；scale：乘上「填滿/完整」算出的基本大小；rotation：度，順時針 */
  transform: Transform;
  blend?: BlendMode;
  cornerRadius?: number; // 0–0.5，佔短邊的比例（畫中畫圓角）
  outline?: Outline;
  crop?: Crop;
  /**
   * 進場轉場：跟前面緊接的同類素材（影像接影像、貼圖接貼圖、字卡接字卡）之間的效果，以兩個片段的接縫為中心。
   * duration＝總長；before＝佔前一段結尾幾秒、after＝佔這一段開頭幾秒（沒寫就各一半，舊資料也是）。
   */
  transitionIn?: {
    kind: TransitionKind;
    duration: number;
    /** 沒寫＝邊轉邊播（兩段重疊，市面上的做法）；'hold'＝停格轉場：前一段播完、轉場時間插在兩段中間（兩段都停格）、後一段再從頭播。後一段的 start 已經往後挪了 duration，中間是空白 */
    mode?: 'hold';
    before?: number;
    after?: number;
    /** 轉場時的聲音（沒寫＝交叉淡化）；cut／custom 的時間點都是「相對接縫的秒數」 */
    audio?: 'cross' | 'cut' | 'custom' | 'prev' | 'next' | 'mute';
    /** cut：從哪個時間直接換成後一段的聲音（沒寫＝接縫，0） */
    audioCut?: number;
    /** custom：前一段的聲音停在哪（沒寫＝接縫，0；可以是負的） */
    audioOutA?: number;
    /** custom：後一段的聲音從哪裡開始（沒寫＝接縫，0；可以等轉場結束之後） */
    audioInB?: number;
  };
  /**
   * 整段效果（特效分頁的「整段」）：捲動＝從畫面下面外面捲進來、一路往上捲到出去（持續整個片段）；
   * 滑入滑出＝開頭從右邊滑進來、結尾往左滑出去。任何影像、貼圖、文字、版型都能用；版型外框的整組一起動
   */
  motion?: 'drift' | 'slide';
  /** 單一素材的進場特效（這個素材當 B，一定從開頭開始）與出場特效（這個素材當 A，一定在結尾結束）；duration＝特效幾秒 */
  inEffect?: { kind: EffectKind; duration: number };
  outEffect?: { kind: EffectKind; duration: number };
  /** 定格（關鍵影格），照時間排序；沒有＝照 transform */
  keyframes?: Keyframe[];
  /** 物件本身的手動調色（沒有定格時用它；有定格時是沒寫的項目的底） */
  adjust?: Partial<Adjust>;
  /** 色調組合（黑白、復古、清新…）＋強度；實際調色＝組合×強度＋手動調整 */
  look?: LookRef;
};

/**
 * 調色：各項 −1～+1（0＝不變；褪色 0～1）。算法見 engine/grade.ts。
 * 舊專案只有前面的亮度、飽和度、色溫、色調四項，其他沒寫＝0。
 */
export type Adjust = {
  /** 曝光 */
  exposure: number;
  /** 對比 */
  contrast: number;
  /** 高光（只動亮部） */
  highlights: number;
  /** 陰影（只動暗部） */
  shadows: number;
  /** 黑點（正＝黑色變灰、負＝黑色更黑） */
  blacks: number;
  /** 亮度（中間調） */
  brightness: number;
  /** 飽和度 */
  saturation: number;
  /** 鮮艷度（越不飽和的顏色加越多） */
  vibrance: number;
  /** 色溫（冷↔暖） */
  temperature: number;
  /** 色調（綠↔洋紅） */
  tint: number;
  /** 褪色（0～1，復古／日系用） */
  fade: number;
};

/** 色調組合（濾鏡）：預設的一組調整值×強度（0～1），再加上手動調整；見 engine/grade.ts 的 LOOKS */
export type LookRef = {
  id: 'bw' | 'bwHigh' | 'vintage' | 'fresh' | 'cool' | 'warm' | 'cinema' | 'japan' | 'vivid';
  amount: number;
};

/**
 * 定格（關鍵影格）：這個物件在「開始後 t 秒」的位置、大小、旋轉、透明度與色調；
 * 兩個定格之間全部線性漸變；第一個之前、最後一個之後維持那一個的樣子。
 * adjust 沒寫的項目沿用物件本身的色調。
 */
export type Keyframe = {
  t: number;
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
  adjust?: Partial<Adjust>;
  /**
   * 這個定格的色調組合：沒寫＝沿用物件本身的；null＝這個定格明確不用色調組合（原色）。
   * 兩個定格之間用「實際調色值」（組合×強度＋手動）逐項內插，所以可以從原色漸漸變成黑白。
   */
  look?: LookRef | null;
  /** 在這個定格的時間「原地動一下」（震／彈／晃／跳）；不是進場、離場或轉場 */
  pulse?: { kind: 'shake' | 'pop' | 'wobble' | 'jump'; duration: number; strength: number };
};

/** 單一素材的特效：32 種轉場，字卡另外有「打字」 */
export type EffectKind = TransitionKind | 'typewriter';

export type VideoItem = ItemBase & {
  /** audio＝背景音樂（只放在 audio 軌，沒有畫面） */
  type: 'video' | 'image' | 'audio';
  assetId: string;
  trimIn: number; // 素材內的起點（秒）
  speed: number; // 0.25–4；照片固定 1
  volume: number; // 0–2（200%）
  /** 聲音淡入／淡出的秒數（影片與音樂都能用）；沒有＝0 */
  fadeIn?: number;
  fadeOut?: number;
  fit: 'cover' | 'contain';
  /** 自由形狀裁切：多邊形的點，座標是「原始素材畫面」的比例 0–1（只留多邊形裡面，外面透明） */
  mask?: [number, number][];
  /**
   * 點陣圖遮罩（裁切模式的筆刷／橡皮擦）：PNG data URL，座標是整張原始素材畫面，不透明＝留下、透明＝去掉。
   * 有它時優先於 mask（多邊形）。
   */
  maskBitmap?: string;
  /**
   * 裁切模式的編輯內容（一般裁切的四邊、自由裁切的多邊形、筆刷／橡皮擦的筆畫），讓下次進裁切可以接著改。
   * 有筆畫時才存（沒有筆畫時 crop／mask 本身就是全部）。maskBitmap 是它畫出來的結果。
   */
  cropEdit?: { crop: Crop; mask: [number, number][] | null; strokes: CropStroke[] };
  /** 多格版型：這個物件所在的格子（佔畫面寬、高的比例）。裁切模式完成時，畫面會填滿這個格子 */
  cell?: { x: number; y: number; w: number; h: number };
  /** 版型裡的貼圖／音效（不是外框、不是格子）：有 group 又沒有 cell 的影像物件預設會被當成外框，所以要標記 */
  member?: true;
  /** 版型的格子：使用者單獨動過這一格的位置／大小（放大、平移）。有它就不被「格子回到洞裡」的保險拉回去 */
  cellEdit?: true;
  /** 同一個版型的物件（外框與各格）共用的 id：一起縮放、移動、同一段時間，也用來「刪除整個版型」 */
  group?: string;
  /** 版型外框專用：看得到的範圍（佔整張外框圖的比例）；選取框、點選範圍用它，不用整張透明的圖 */
  visible?: { x: number; y: number; w: number; h: number };
  /** 版型外框專用：用哪個版型、外框的顏色與透明度（之後改顏色要重畫外框圖用；舊專案沒有） */
  frameStyle?: {
    layout: string;
    color: string;
    opacity: number;
    /** 自訂格數（layout==='grid'）的列、欄 */
    rows?: number;
    cols?: number;
    /** 版型占畫面的寬、高比例（沒有＝整個畫面）；調整版型大小會改它 */
    box?: { w: number; h: number };
    /** 自訂每一格的範圍（佔畫面寬、高的比例，照格號順序）。在預覽上拖格子大小會寫進來；改格數、版型大小、框線粗細會清掉 */
    cells?: { x: number; y: number; w: number; h: number }[];
    /** 格子之間框線的粗細倍數（沒有＝1，原本的粗細；0＝沒有框線，最大 3） */
    line?: number;
    /** 只有格子之間分隔線的粗細倍數（0＝格子貼在一起，最大 3）。沒有＝分隔線跟 line 一樣；有＝分隔線用它，格子離外框邊的距離仍用 line */
    gap?: number;
  };
  /** 版型外框專用：最後選的排法（同步＝各格都從版型開頭；依序＝一格接一格，之後加素材／改長度會把後面的格子往後推）。沒有＝同步 */
  layoutPlay?: 'sync' | 'seq';
  /** 版型外框專用：格子沒素材可播的空檔——停格＝停在前一段最後一格、色塊＝格子的 fill 色、透明＝不畫。沒有＝舊版型的行為（有 fill 才畫色塊） */
  gapMode?: 'hold' | 'fill' | 'none';
  /** 只在計算畫面時暫時出現（不存檔）：這個格子素材是空檔裡的停格，before＝停在第一格、after＝停在最後一格，不 play()、沒有聲音 */
  hold?: 'before' | 'after';
  /** 動態模板的格子：格子的範圍從 from（佔畫面寬、高的比例）在 t0–t1 秒（片段開始後）滑到 cell；之前停在 from */
  cellAnim?: { from: { x: number; y: number; w: number; h: number }; t0: number; t1: number };
  /** 動態模板外框：這個版型是哪一種動態模板（有整套的時間表，見 engine/story.ts） */
  template?: 'story3';
  /**
   * 保留聲音的範圍（素材秒數，可以有好幾段）：範圍外靜音，片段本身不拆開、畫面不變；沒有這個欄位＝整段都有聲音。
   * 影片原音、背景音樂都能用（音訊分頁的「靜音標記」）。
   */
  audioRanges?: [number, number][];
};

/**
 * 轉場種類（見 engine/transitions.ts 的目錄）。2026-11-13 前存的舊名稱（fade、black、white、push、rise、zoom）
 * 讀進來時由 migrate 換成新名稱。
 */
export type TransitionKind =
  | 'dissolve'
  | 'blackflash'
  | 'whiteflash'
  | 'overexpose'
  | 'zoomDissolve'
  | 'moveL'
  | 'moveR'
  | 'moveU'
  | 'moveD'
  | 'rollDown'
  | 'rollUp'
  | 'circleOut'
  | 'topOut'
  | 'bottomOut'
  | 'blur'
  | 'defocus'
  | 'fastL'
  | 'fastR'
  | 'slideL'
  | 'slideR'
  | 'slideU'
  | 'slideD'
  | 'zoomIn'
  | 'zoomOut'
  | 'flash'
  | 'filmUp'
  | 'filmLeft'
  | 'grid4'
  | 'grid9'
  | 'glitch1'
  | 'glitch2'
  | 'glitch3';

// 字卡（規格見 docs/TEXT_CARDS.md）。新欄位都是選填，Phase 2 存的舊字卡不用轉換。
export type Stroke = {
  color: string;
  width: number; // 從字緣往外的厚度，px（1080 基準）
  /** 只有字塊框線用：框線自己的透明度 0–1；沒有＝跟字塊填滿的透明度一樣（舊專案的長相） */
  opacity?: number;
};
export type TextShadow = { color: string; blur: number; x: number; y: number };
export type TextRun = {
  text: string;
  fontId: string;
  size: number; // px，以 1080（畫面短邊）為基準
  color: string;
  letterSpacing: number; // em，-0.2 ~ 1.0
  lineHeight: number; // 倍數，0.8 ~ 2.5
  weight: 'normal' | 'bold';
  /** 文字本身（含描邊、陰影）的透明度 0.1–1，沒有＝1；字塊、裝飾各自有自己的透明度 */
  opacity?: number;
  italic?: boolean; // 字型沒有斜體就斜切 -12°
  /** 多層描邊（由外到內，畫的時候依厚度由大到小）。例：白 12 + 粉 6 */
  strokes?: Stroke[];
  shadow?: TextShadow;
};
/** 文字樣式（一套）：新增文字時沿用上一次的樣式、「套用樣式到所有文字」都用這組欄位 */
export type TextStyle = Pick<
  TextRun,
  | 'fontId'
  | 'size'
  | 'color'
  | 'opacity'
  | 'weight'
  | 'italic'
  | 'letterSpacing'
  | 'lineHeight'
  | 'strokes'
  | 'shadow'
>;
export const TEXT_STYLE_KEYS = [
  'fontId',
  'size',
  'color',
  'opacity',
  'weight',
  'italic',
  'letterSpacing',
  'lineHeight',
  'strokes',
  'shadow',
] as const;

export type DecorationKind =
  | 'tail-loop'
  | 'wave-underline'
  | 'dashed-underline'
  | 'dotted-underline'
  | 'double-line'
  | 'marker'
  | 'scribble-circle'
  | 'arrow-curve'
  | 'sparkles'
  | 'hearts'
  | 'slashes'
  | 'check'
  | 'corner-brackets';
/** 字卡裝飾。width：線寬，佔文字墨跡高度的比例（星星、愛心、螢光筆不用） */
export type Decoration = {
  kind: DecorationKind;
  color: string;
  width: number;
  /** 與文字的距離，佔字高的比例（−1 ~ 3，預設 0）；螢光筆是上下位置 */
  gap?: number;
  /** 大小倍數（0.2 ~ 4，預設 1）：星星、愛心、打勾、彎箭頭 */
  scale?: number;
  /** 長度，佔預設長度（文字墨跡寬）的比例（0.2 ~ 1.5，預設 1）：底線類、螢光筆、尾端圈圈的直線段 */
  length?: number;
  /** 長度不是 1 時，線靠哪一邊（預設置中）；尾端圈圈固定從圈圈往左延伸，不用這個 */
  align?: 'start' | 'center' | 'end';
  /** 透明度 0.1 ~ 1（預設 1） */
  opacity?: number;
};
export type BoxShape =
  | 'rect'
  | 'roundRect'
  | 'pill'
  | 'ellipse'
  | 'triangle'
  | 'diamond'
  | 'parallelogram'
  | 'trapezoid'
  | 'pentagon'
  | 'hexagon'
  | 'octagon'
  | 'cross'
  | 'snip'
  | 'heart'
  | 'cloud'
  | 'cylinder'
  | 'speech-rect'
  | 'speech-round'
  | 'speech-oval'
  | 'thought'
  | 'burst-bubble'
  | 'star4'
  | 'star5'
  | 'star6'
  | 'star8'
  | 'burst'
  | 'badge'
  | 'banner'
  | 'tag'
  | 'arrow-right'
  | 'chevron'
  | 'step'
  | 'doc';
/** 字塊（字卡的底色塊）。尺寸＝文字墨跡 + 四邊內距，所以上下左右分開調才會準 */
export type CardBox = {
  shape: BoxShape;
  fill: string;
  /** false＝不要底色，只畫框線（沒有＝要填滿） */
  fillOn?: boolean;
  opacity: number; // 填滿的透明度 0–1
  padding: { top: number; right: number; bottom: number; left: number }; // px（1080 基準）
  nudgeY: number; // 文字在字塊內的垂直微調 px
  radius?: number; // roundRect / speech-round 的圓角 px；pill 固定半圓
  stroke?: Stroke; // 字塊外框（畫在圖形邊緣）
  tailDir?: 'bottom-left' | 'bottom-right'; // 對話框尾巴方向（預設左下）
  /** 圖形調整值（凹槽深度、角的圓滑、尾巴位置…），key 見 engine/shapes.ts 的 ADJUST；沒有＝預設長相 */
  adj?: Record<string, number>;
};
export type TextCard = {
  runs: TextRun[];
  align: 'left' | 'center' | 'right';
  /** 文字區寬度 px（1080 基準），超過自動換行；沒有＝依文字長度 */
  width?: number;
  box?: CardBox;
  decorations?: Decoration[];
};
export type TextItem = ItemBase & {
  type: 'text';
  /** 版型某一格的「空白畫面」上的文字：那一格的軌道 id（「這一格」視窗用它找回來） */
  cellFor?: string;
  /** 色塊素材（格子裡穿插的色塊）上的文字：那一段色塊的物件 id；色塊移動、改長度、刪除時文字跟著 */
  onItem?: string;
  card: TextCard;
  /** 屬於哪個動態模板（標題、副標）：模板整個移動、拿掉、改長度時它們跟著 */
  group?: string;
  /** 字體輪播：開始後 until 秒內每 interval 秒換下一個字體（依序輪流），之後固定用 fonts[0] */
  fontCycle?: { fonts: string[]; interval: number; until: number };
  /** 還沒輸入內容（新增文字的提示狀態）：內容是空的，預覽顯示半透明的「點兩下編輯文字」，匯出不畫 */
  placeholder?: boolean;
  /** 文字樣式特效（IG 那種，整段一直動）；沒有＝無 */
  textFx?: { kind: TextFxKind };
  /** 動態字卡（64 式，docs/plans/2026-11-16-kinetic-text.md）：整個畫面大小的舞台，字卡的文字拆成詞照那一式動；跟 textFx 二選一 */
  kinetic?: {
    id: KineticId;
    /** 強調色（放射線、色塊、底條…）；沒有＝照那一式原版的配色 */
    accent?: string;
    /** 舞台底色（色碼）；沒有＝透明。（K0 存過原版配色名稱 'ink' 等，讀的時候換成色碼） */
    bg?: string;
    /** 顯示範圍（框）的大小，佔畫面寬、高的比例；框的中心＝字卡的位置。沒有＝那一式的預設框。框外一律看不到 */
    size?: { w: number; h: number };
    /** 框的邊緣淡出：none 不淡、v 上下、h 左右；沒有＝那一式的預設 */
    fade?: KineticFade;
    /** 邊緣淡出的寬度（佔框的比例，0.05～0.45）；沒有＝0.25 */
    fadeW?: number;
    /** 重擊排字：沒有按 Enter 換行時，'auto'＝超過 8 個字自動換行；沒有＝全部排成一行（太多字就縮小） */
    wrap?: 'auto';
    /** 速度倍數（0.5、1、1.5、2）；沒有＝1 */
    speed?: number;
    /** 副標（有副標的那幾式：巨字橫移的底帶小字、環繞的圈上字、標題輪替的標籤）；沒有或空白＝照那一式原來的 */
    sub?: string;
    /** 字卡比一輪長的時候：loop 重複播放（預設）、hold 播到字完整呈現就停在那一格（不消失） */
    end?: 'loop' | 'hold';
    /** hold 時速度由字卡的長度算（字卡多長，特效就在那段時間內播完，見 engine/kinetic/speed.ts）；沒有＝照 speed（舊專案） */
    fit?: boolean;
    /** 字的大小跟著文字〔版面〕〔大小〕（÷ 96）；沒有＝舊專案，照舊不跟（使用者動過〔大小〕才會有） */
    sizeOn?: boolean;
  };
};

/** 動態字卡框的邊緣淡出：不淡、上下、左右 */
export type KineticFade = 'none' | 'v' | 'h';

/** 動態字卡 65 式的 id（照原版順序：登場、流動、切換、強調、空間、歌詞、綜藝、恐怖各 8 式） */
export type KineticId =
  | 'burst'
  | 'hit'
  | 'hitline'
  | 'stamp'
  | 'punch'
  | 'stack'
  | 'stretch'
  | 'through'
  | 'squash'
  | 'crawl'
  | 'drift'
  | 'echo'
  | 'slant'
  | 'path'
  | 'ticker'
  | 'depth'
  | 'tape'
  | 'flap'
  | 'flip'
  | 'type'
  | 'slot'
  | 'odo'
  | 'swapline'
  | 'led'
  | 'split'
  | 'glitch'
  | 'marker'
  | 'shake'
  | 'neon'
  | 'bob'
  | 'track'
  | 'fill'
  | 'focus'
  | 'cube'
  | 'crawl3d'
  | 'orbit'
  | 'tunnel'
  | 'scatter'
  | 'extrude'
  | 'blinds'
  | 'block'
  | 'kara'
  | 'popsync'
  | 'dual'
  | 'beat'
  | 'soft'
  | 'lyrics'
  | 'trail'
  | 'mix'
  | 'vpop'
  | 'slam'
  | 'lines'
  | 'marks'
  | 'telop'
  | 'emph'
  | 'bouncy'
  | 'star'
  | 'flick'
  | 'drip'
  | 'creep'
  | 'ghost'
  | 'corrupt'
  | 'mirror'
  | 'torch'
  | 'melt';

/** 文字樣式特效（整段字卡一直在動）：閃爍（亮光掃過）、發光閃亮、方格字、震動 */
export type TextFxKind = 'shimmer' | 'sparkle' | 'pixel' | 'shake';

export type Item = VideoItem | TextItem;

/**
 * 軌道種類：素材只能放進同種類的軌道。
 * media＝影片／照片／貼圖（原本的主軌與疊加合併）、effect＝特效（之後）、text＝字卡、audio＝音樂／音效。
 * tracks 陣列由下往上＝圖層順序，並且依種類分區排好：影像 → 特效 → 字卡 → 音訊（音訊沒有畫面，時間軸畫在最下面）。
 * 同一區裡的軌道可以自由換順序，不能跨區。
 */
export type TrackKind = 'media' | 'sticker' | 'text' | 'audio';

export type Track = {
  id: string;
  kind: TrackKind;
  name: string;
  hidden: boolean;
  locked: boolean;
  muted?: boolean;
  /**
   * 版型：外框軌（frame）與各格的軌道（cell）共用同一個 group。時間軸上只畫外框那一條（代表整個版型），
   * 各格的軌道藏起來；在預覽上點格子可以個別選片段。
   */
  group?: string;
  /** 'cell'＝版型的格子軌（貼在外框那一列下面）；'member'＝版型裡的文字／貼圖／音效軌（只在版型展開時看得到）。'frame' 是舊資料（外框自己一條軌），載入時會轉成一般影像軌 */
  groupRole?: 'frame' | 'cell' | 'member';
  /** 格子軌是版型的第幾格（1 起算）。同一格可以有好幾條格子軌（同一個 cellNo、同一個 cell 範圍），陣列順序＝這一格裡的上下 */
  cellNo?: number;
  /** 格子軌：這一格的位置（佔畫面寬、高的比例）。格子還沒放素材時靠它知道在哪 */
  cell?: { x: number; y: number; w: number; h: number };
  /** 格子軌道：素材放完（或這段時間沒有素材）時，格子顯示的色塊顏色 */
  fill?: string; // 'black'／'white'（舊值）或任何色碼
  items: Item[];
};

export type Project = {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  /** 'custom'＝使用者在預覽上拖出來的比例（寬高就是 width／height） */
  aspect: Aspect | 'custom';
  /** true = 比例跟著第一個素材自動決定（使用者手動改過比例就變 false）；舊專案沒有這個欄位＝false */
  aspectAuto?: boolean;
  width: number;
  height: number;
  fps: number;
  assets: Asset[];
  tracks: Track[];
  thumbnail?: string;
  /** 自訂封面（JPEG data URL，長邊 480）；沒有＝用第一個素材的縮圖 */
  cover?: string;
  /** 最後一次新增或編輯的文字樣式；新增文字沿用它，才不會跟之前的不一樣 */
  lastTextStyle?: TextStyle;
  /** 2＝2026-11-12 起：影像軌統一、沒有主軌；舊的 1 讀進來時由 migrateProject 轉換 */
  version: 2;
};
