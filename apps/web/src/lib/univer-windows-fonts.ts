import { FontCategory, type IFontConfig, type IFontService } from '@univerjs/ui'

// Font-family names only, not font files. Windows 11 core and optional language
// font families: https://learn.microsoft.com/en-us/typography/fonts/windows_11_font_list
// Bold/italic remain native formatting, not separate dropdown entries.
const WINDOWS_FONT_FAMILIES: readonly string[] = [
  // Keep Chinese names as distinct values: imported font names are not rewritten.
  '楷体', '仿宋', '黑体', '宋体', '新宋体', '等线', '微软雅黑',
  '微軟正黑體', '標楷體', '細明體', '新細明體',
  'KaiTi', 'FangSong', 'SimHei', 'SimSun', 'NSimSun', 'DengXian',
  'Microsoft YaHei', 'Microsoft YaHei UI', 'Microsoft JhengHei', 'Microsoft JhengHei UI',
  'DFKai-SB', 'MingLiU', 'PMingLiU', 'MingLiU_HKSCS',
  'SimSun-ExtB', 'MingLiU-ExtB', 'PMingLiU-ExtB', 'MingLiU_HKSCS-ExtB',
  // Windows core font families, including the UI and symbol families.
  'Arial', 'Arial Black', 'Bahnschrift', 'Calibri', 'Cambria', 'Cambria Math', 'Candara',
  'Cascadia Code', 'Cascadia Mono', 'Comic Sans MS', 'Consolas', 'Constantia', 'Corbel',
  'Courier New', 'Ebrima', 'Franklin Gothic Medium', 'Gabriola', 'Gadugi', 'Georgia',
  'HoloLens MDL2 Assets', 'Impact', 'Ink Free', 'Javanese Text', 'Leelawadee UI',
  'Lucida Console', 'Lucida Sans Unicode', 'Malgun Gothic', 'Marlett',
  'Microsoft Himalaya', 'Microsoft New Tai Lue', 'Microsoft PhagsPa',
  'Microsoft Sans Serif', 'Microsoft Tai Le', 'Microsoft Yi Baiti', 'Mongolian Baiti',
  'MS Gothic', 'MS PGothic', 'MS UI Gothic', 'MV Boli', 'Myanmar Text', 'Nirmala UI',
  'Palatino Linotype', 'Segoe Fluent Icons', 'Segoe MDL2 Assets', 'Segoe Print',
  'Segoe Script', 'Segoe UI', 'Segoe UI Emoji', 'Segoe UI Historic', 'Segoe UI Symbol',
  'Segoe UI Variable', 'Sitka Banner', 'Sitka Display', 'Sitka Small', 'Sitka Heading',
  'Sitka Subheading', 'Sitka Text', 'Sylfaen', 'Symbol', 'Tahoma', 'Times New Roman',
  'Trebuchet MS', 'Verdana', 'Webdings', 'Wingdings', 'Yu Gothic', 'Yu Gothic UI',
  // Optional language / pan-European supplemental fonts (not installed on every PC).
  'Aldhabi', 'Andalus', 'Arabic Typesetting', 'Microsoft Uighur', 'Sakkal Majalla',
  'Simplified Arabic', 'Simplified Arabic Fixed', 'Traditional Arabic', 'Urdu Typesetting',
  'Shonar Bangla', 'Vrinda', 'Euphemia', 'Plantagenet Cherokee', 'Aparajita', 'Kokila',
  'Mangal', 'Sanskrit Text', 'Utsaah', 'Nyala', 'Shruti', 'Raavi',
  'Aharoni', 'David', 'FrankRuehl', 'Gisha', 'Levenim MT', 'Miriam', 'Miriam Fixed',
  'Narkisim', 'Rod', 'BIZ UDGothic', 'BIZ UDPGothic', 'BIZ UDMincho', 'BIZ UDPMincho',
  'Meiryo', 'Meiryo UI', 'MS Mincho', 'MS PMincho', 'UD Digi Kyokasho N',
  'UD Digi Kyokasho NK', 'UD Digi Kyokasho NP', 'Yu Mincho', 'Tunga',
  'DaunPenh', 'Khmer UI', 'MoolBoran', 'Batang', 'BatangChe', 'Dotum', 'DotumChe',
  'Gulim', 'GulimChe', 'Gungsuh', 'GungsuhChe', 'DokChampa', 'Lao UI', 'Kartika',
  'Kalinga', 'Arial Nova', 'Arial Nova Cond', 'Georgia Pro', 'Georgia Pro Cond',
  'Gill Sans Nova', 'Gill Sans Nova Cond', 'Neue Haas Grotesk Text Pro',
  'Rockwell Nova', 'Rockwell Nova Cond', 'Verdana Pro', 'Verdana Pro Cond',
  'Iskoola Pota', 'Estrangelo Edessa', 'Latha', 'Vijaya', 'Gautami', 'Vani',
  'Angsana New', 'AngsanaUPC', 'Browallia New', 'BrowalliaUPC', 'Cordia New',
  'CordiaUPC', 'DilleniaUPC', 'EucrosiaUPC', 'FreesiaUPC', 'IrisUPC', 'JasmineUPC',
  'KodchiangUPC', 'Leelawadee', 'LilyUPC',
]

const MONOSPACE_FAMILIES = new Set([
  'Cascadia Code', 'Cascadia Mono', 'Consolas', 'Courier New', 'Lucida Console',
  'NSimSun', '新宋体', 'Simplified Arabic Fixed', 'Miriam Fixed',
])
const HANDWRITING_FAMILIES = new Set([
  '楷体', 'KaiTi', '標楷體', 'DFKai-SB', 'Comic Sans MS', 'Ink Free', 'Segoe Print', 'Segoe Script',
])

/** Append to this Univer instance via its native font service, without replacing defaults. */
export function registerWindowsFonts(
  fontService: Pick<IFontService, 'getFonts' | 'addFont'>,
): void {
  const registered = new Set(fontService.getFonts().map(({ value }) => value))
  for (const value of WINDOWS_FONT_FAMILIES) {
    // Preserve native entries/labels/categories and remain safe on repeat initialization
    // or a future Univer release that adds some of these font families itself.
    if (registered.has(value)) continue
    const font: IFontConfig = { value, label: value }
    if (MONOSPACE_FAMILIES.has(value)) font.category = FontCategory.MONOSPACE
    else if (HANDWRITING_FAMILIES.has(value)) font.category = FontCategory.HANDWRITING
    fontService.addFont(font)
    registered.add(value)
  }
}
