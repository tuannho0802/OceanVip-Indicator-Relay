//+------------------------------------------------------------------+
//| OceanRelay.mq5  v0.4.0  (DANH LENH + RETRY + KHOP GIA + BU LENH)|
//| Ping Gateway cuc bo moi InpPingSec giay: gui tai khoan + lenh    |
//| dang mo, nhan tin hieu OCEAN (da duoc Gateway kiem chu ky HMAC), |
//| mo 3 lenh cung Entry/SL voi TP1/TP2/TP3, ack ket qua.            |
//| v0.3.0: mat ket noi may chu giao dich (retcode 6/10031...) thi   |
//| THU LAI cho du 3 lenh TP1/2/3 neu gia con trong sai so; gia lech |
//| Entry qua InpMaxDevPips thi KHONG danh (kiem tung lenh, kiem lai |
//| ca gia khop sau khi vao).                                        |
//| v0.4.0: BU LENH (tuy chon, mac dinh TAT): chan nao con thieu     |
//| (loi san/terminal, het thoi gian thu lai, gia di xa, hoac tin    |
//| hieu den tre/EA khong phan hoi) thi DAT BU lenh cho (Limit/Stop) |
//| tai Entry cua Signal, tu huy sau N giay (InpMakeupExpirySec).    |
//| EA bao Setup (input) va lenh cho len Server de hien tren giao dien|
//| v0.8.0: HOI NHANH: ngoai ping day du moi InpPingSec giay, EA hoi |
//| Gateway "co gi moi" moi InpFastPollMs (250 ms) bang goi tin nhe  |
//| (/v1/poll, chi login + ack). Gateway cu khong co /v1/poll thi EA |
//| tu quay ve nhip cu. Viec moi giay (BE, loc gio...) giu nhip 1s.  |
//| v0.6.1: them InpSLToTP1AfterTP2 (mac dinh TAT): TP2 chot lai thi|
//| SL lenh TP3 con lai doi ve gia TP1.                              |
//| v0.8.0: QUAN LY VON (mac dinh TAT): lot theo % rui ro tu khoang  |
//| SL (InpRiskPercent) + gioi han lo trong ngay (InpDailyLoss...).  |
//| v0.9.0: LICH SU LENH DA DONG (dl=) + tien te tai khoan (cur=)    |
//| de Server ve anh tong ket loi nhuan gui Telegram. Khong doi cach |
//| vao lenh. EA cu van chay, chi khong co anh tong ket.             |
//| v0.10.0: NEN CHO ANH CHART: Gateway gui dong C|id|SYM|TF|N,      |
//| EA tra nen OHLC (gio UTC) o lan hoi ke tiep bang bars=. Ping     |
//| day du bao cap=bars (Gateway chi gui C| cho EA moi). Khong doi   |
//| cach vao lenh.                                                   |
//| v0.11.0: NEN DUNG GIO: CopyRates cua symbol/khung chua dong bo   |
//| tra du lieu CU. EA cho SERIES_SYNCHRONIZED va nen cuoi chua tick |
//| cuoi toi 4 giay, giu am cac symbol da hoi (doc moi 30 giay), gui |
//| kem dong @ (gio san, TimeGMT, tick cuoi, dong bo) de Server chi  |
//| ve anh khi nen dung gio Entry. Lam tron lech gio san 30 phut.    |
//| v0.12.0: lich su co LO (thieu nen giua chung): EA tu mo chart   |
//| symbol/khung do (InpBarsOpenChart); Server chan anh co lo. Bao  |
//| cap=bars,mt5 cho bang Terminal lay nen.                         |
//| BreakEven (tuy chon, mac dinh TAT): khi lenh TP1 (hoac TP2) chot |
//| lai thi doi SL cac lenh con lai ve gan gia vao N don vi.         |
//| EA chi noi chuyen voi Gateway/Server tren VPS (khong goi Worker).|
//| LOC GIO + LOC TIN MANH (moi): ngung VAO THEM lenh theo khung gio |
//| (VD 23:00-05:00, 07:30-08:03) va quanh tin CPI/Fed/NFP (-30p/+5p)|
//| MAC DINH InpAllowTrading=false: chi theo doi, KHONG dat lenh.    |
//| Chua duoc bien dich tren MT5 that: thu tren DEMO truoc.          |
//| Dat http://127.0.0.1:47860 vao Tools > Options > Expert Advisors |
//| > Allow WebRequest for listed URL (doi cong thi sua InpGateway). |
//+------------------------------------------------------------------+
#property copyright "Ocean Relay"
#property version "1.00"
#property strict

#include <Trade\Trade.mqh>

#define EA_VER "0.12.0"

input string InpGateway = "http://127.0.0.1:47860";  // Gateway cuc bo (phai nam trong Allow WebRequest)
input int    InpPingSec = 2;                         // Nhip ping (giay, toi thieu 1)
input int    InpTimeoutMs = 1500;                    // Timeout WebRequest (ms)
input int    InpFastPollMs = 250;                    // Hoi nhanh tin hieu moi (ms, 50-1000; 0 = tat, chi ping moi InpPingSec giay nhu cu)
input int    InpFastTimeoutMs = 500;                 // Timeout hoi nhanh (ms): Gateway cham hon thi bo lan nay, khong treo EA
input string InpTerminalId = "";                     // De trong = login@server
input bool   InpAutoSymbol = true;                   // Ten symbol khong khop thi tim ten gan nhat o san (XAUUSD -> XAUUSDm, XAUUSD.a ...)

enum ENUM_BE_TRIGGER { BE_AFTER_TP1 = 1,
                       BE_AFTER_TP2 = 2 };
enum ENUM_BE_UNIT { BE_UNIT_PRICE = 0,
                    BE_UNIT_PIPS = 1 };
enum ENUM_TIME_SOURCE { TIME_SOURCE_LOCAL = 0,  // Giờ VPS (giờ Local của máy tính) - MẶC ĐỊNH
                        TIME_SOURCE_SERVER = 1, // Giờ Broker (giờ máy chủ giao dịch)
                        TIME_SOURCE_UTC = 2 };  // Giờ UTC/GMT

input group "=== DANH LENH (mac dinh TAT) ==="
input bool   InpAllowTrading = false;                // CONG TAC TONG: false = chi theo doi, khong dat lenh
input double InpLotPerOrder  = 0.01;                 // Lot moi lenh (moi tin hieu mo 3 lenh = 3 x lot nay)
input double InpMaxTotalLots = 0.30;                 // Tong lot cac lenh dang mo cua EA (magic nay) toi da
input int    InpMaxAgeSec    = 60;                   // Bo tin hieu cu hon so giay nay
input double InpMaxDevPips   = 10.0;                 // Sai so cho phep so voi gia Entry cua Signal (pip; vang: 1 pip = 0.1 gia nen 10 pip = 1.0 gia). Gia lech hon thi KHONG danh. 0 = khong kiem
input int    InpPipPoints    = 0;                    // So point trong 1 pip (0 = tu dong: 10 point; vang 3 so le gia >= 1000 la 100 point)
input int    InpSlippagePts  = 30;                   // Truot gia toi da khi khop (point); thuc te con bi gioi han boi phan sai so con lai cua InpMaxDevPips
input bool   InpCloseBadFill = false;                // Lenh khop lech Entry qua InpMaxDevPips (san bo qua truot gia): true = dong lenh do ngay; false = chi canh bao va ngung mo not cac lenh con lai
input int    InpRetrySec     = 1;                    // Loi tam thoi khi vao lenh (mat ket noi, requote, timeout...): thu lai moi so giay nay
input int    InpRetryMaxSec  = 120;                  // Thu lai toi da so giay ke tu khi nhan tin hieu (het han thi bo; gia di qua InpMaxDevPips thi bo ngay)
input bool   InpTP3Only      = false;                // true: chi mo 1 lenh toan bo (lot x3) voi TP3
input long   InpMagic        = 20261109;             // Magic number cua EA (de nhan lenh cua chinh no)
input string InpComment      = "OCEAN";              // Tien to comment lenh

input group "=== SL/TP MO RONG (xa hon gia goc cua tin hieu) ===" input double InpSLExtend = 0.0; // SL xa hon X gia so voi SL goc (BUY: SL thap hon, SELL: SL cao hon). 0 = giu nguyen. Nhap AM (VD -0.5) = SL GAN lai 0.5 gia
input double InpTP1Extend = 0.5;                                                                  // TP1 xa hon TP1 goc X gia (BUY: cao hon, SELL: thap hon). Mac dinh 0.5 gia (XAUUSD: 0.5 USD). 0 = giu nguyen. Nhap AM (VD -0.5) = TP1 GAN lai 0.5 gia
input double InpTP2Extend = 0.5;                                                                  // TP2 xa hon TP2 goc X gia. Mac dinh 0.5 gia. 0 = giu nguyen. Am = TP2 GAN lai
input double InpTP3Extend = 0.5;                                                                  // TP3 xa hon TP3 goc X gia (cung ap dung khi InpTP3Only = true). Mac dinh 0.5 gia. 0 = giu nguyen. Am = TP3 GAN lai

input group "=== BREAKEVEN (mac dinh TAT) ===" input bool InpBEEnable = false; // BAT/TAT BreakEven (chi hoat dong khi InpAllowTrading = true)
input ENUM_BE_TRIGGER InpBETrigger = BE_AFTER_TP1;                             // Kich hoat khi: TP1 chot lai (doi SL TP2+TP3) hoac TP2 chot lai (doi SL TP3)
input double InpBEOffset = 3.0;                                                // N: khoang cach tu GIA VAO toi SL moi (>= 0)
input ENUM_BE_UNIT InpBEUnit = BE_UNIT_PRICE;                                  // Don vi N: GIA (XAUUSD: 3.0 = 3 USD) hoac PIP (1 pip = 10 point)
input bool InpBELockProfit = false;                                            // false: SL phia LO (BUY: Entry-N, SELL: Entry+N). true: khoa lai (BUY: Entry+N, SELL: Entry-N)

input group "=== DOI SL VE TP1 KHI DAT TP2 (mac dinh TAT) ===" input bool InpSLToTP1AfterTP2 = false; // BAT/TAT: khi lenh TP2 chot lai do cham TP thi doi SL lenh TP3 con lai ve GIA TP1 (chi dich theo huong co loi; chi hoat dong khi InpAllowTrading = true; vo hieu khi InpTP3Only = true)

input group "=== BU LENH (mac dinh TAT) ==="
input bool   InpMakeupEnable    = false;             // BAT/TAT bu lenh: chan TP1/2/3 con thieu thi dat Limit/Stop tai Entry (chi hoat dong khi InpAllowTrading = true)
input int    InpMakeupExpirySec = 300;               // N: bu cho tin hieu khong qua N giay tuoi (ke ca da qua InpMaxAgeSec); lenh cho tu huy sau N giay ke tu luc tin hieu phat ra (30..1800)

input group "=== QUAN LY VON: LOT THEO % RUI RO + GIOI HAN LO TRONG NGAY (mac dinh TAT) ==="
input double InpRiskPercent       = 0.0;            // % rui ro MOI TIN HIEU (tong cac chan TP1/2/3 neu cung cham SL), 0..20. 0 = TAT: dung lot co dinh InpLotPerOrder nhu cu
input int    InpRiskBase          = 0;              // Tinh % theo: 0 = Balance, 1 = Equity
input bool   InpRiskUseMinLot     = false;          // Lot tinh ra nho hon lot toi thieu cua san: true = van vao lot toi thieu (rui ro that LON hon %), false = bo tin hieu (ack risk_lot_small)
input int    InpRiskFallback      = 0;              // Khong tinh duoc lot theo rui ro (san khong bao gia tri tick...): 0 = dung lot co dinh InpLotPerOrder, 1 = bo tin hieu (ack risk_calc)
input double InpDailyLossPct      = 0.0;            // Lo toi da trong ngay: % balance DAU NGAY (lo da dong + dang chay, TOAN tai khoan). 0 = TAT
input double InpDailyLossMoney    = 0.0;            // Lo toi da trong ngay: so tien theo TIEN TAI KHOAN (tai khoan cent nhap theo cent: 1000 = 10 USD). 0 = TAT. Bat ca 2 thi nguong nho hon thang
input int    InpDayStartHour      = 0;              // Gio bat dau ngay giao dich (GIO SAN, 0..23). Cham gioi han thi ngung vao lenh toi moc nay hom sau
input bool   InpDailyLossCloseAll = false;          // Cham gioi han: true = dong het vi the cua EA (magic nay). Lenh cho (bu lenh) cua EA luon bi huy

input group "===== LỌC GIỜ NGỪNG VÀO LỆNH (PAUSE TIME FILTER) =====" input bool InpUsePauseFilter = true; // Bật/Tắt lọc giờ ngừng vào lệnh (Tắt = bỏ qua toàn bộ Khung 1/2 bên dưới; chỉ chặn VÀO THÊM lệnh, KHÔNG đóng lệnh đang mở)
input ENUM_TIME_SOURCE InpFilterTimeSource = TIME_SOURCE_LOCAL;                                           // Nguồn giờ dùng cho Khung giờ ngừng + giờ tin nhập tay (Mặc định = Giờ VPS tức giờ Local của máy tính)

input string _SP1 = "--- Khung 1: Đêm 23:00 đến 05:00 (cho phép qua nửa đêm; ngừng vào thêm lệnh) ---"; // ---
input bool InpPause1On = true;                                                                          // Bật/Tắt Khung 1
input int InpPause1StartH = 23;                                                                         // Giờ bắt đầu ngừng
input int InpPause1StartM = 0;                                                                          // Phút bắt đầu ngừng
input int InpPause1EndH = 5;                                                                            // Giờ kết thúc ngừng (nhỏ hơn giờ bắt đầu = qua nửa đêm)
input int InpPause1EndM = 0;                                                                            // Phút kết thúc ngừng

input string _SP2 = "--- Khung 2: 07:30 đến 08:03 (ngừng vào thêm lệnh) ---"; // ---
input bool InpPause2On = true;                                                // Bật/Tắt Khung 2
input int InpPause2StartH = 7;                                                // Giờ bắt đầu ngừng
input int InpPause2StartM = 30;                                               // Phút bắt đầu ngừng
input int InpPause2EndH = 8;                                                  // Giờ kết thúc ngừng
input int InpPause2EndM = 3;                                                  // Phút kết thúc ngừng (hết phút này là được vào lệnh lại, VD 08:03:00)

input group "===== LỌC TIN MẠNH (NEWS FILTER) =====" input bool InpUseNewsFilter = true; // Bật/Tắt tránh giao dịch quanh tin mạnh (chỉ chặn VÀO THÊM lệnh, KHÔNG đóng lệnh đang mở)
input int InpNewsBeforeMin = 30;                                                         // Ngừng vào lệnh TRƯỚC giờ tin N phút (0..720)
input int InpNewsAfterMin = 5;                                                           // Ngừng vào lệnh SAU giờ tin N phút (0..720)

input string _SN1 = "--- Loại tin tự động (MT5: lấy từ Lịch kinh tế MT5 | MT4: không có lịch, dùng danh sách nhập tay bên dưới) ---"; // ---
input string InpNewsCurrency = "USD";                                                                                                 // Đồng tiền của tin cần tránh (MT5 tự động)
input bool InpNewsCPI = true;                                                                                                         // Tin CPI (lạm phát Mỹ: CPI, Core CPI, ...)
input bool InpNewsFed = true;                                                                                                         // Tin Fed (FOMC, quyết định lãi suất, họp báo, biên bản, Chủ tịch Fed phát biểu)
input bool InpNewsNFP = true;                                                                                                         // Tin Nonfarm Payrolls (NFP - bảng lương phi nông nghiệp Mỹ)
input bool InpNewsAllHigh = false;                                                                                                    // Chặn MỌI tin mức ảnh hưởng CAO (High impact) của đồng tiền trên
input string InpNewsExtraWords = "";                                                                                                  // Từ khóa tên tin bổ sung, ngăn bằng dấu ; (VD: PPI;Retail Sales;ISM)

input string _SN2 = "--- Tin nhập tay (MT4 + MT5): mỗi tin dạng yyyy.mm.dd hh:mm, ngăn bằng dấu ; theo Nguồn giờ đã chọn ở trên ---"; // ---
input string InpNewsManual1 = "";                                                                                                     // Danh sách tin nhập tay 1 (VD: 2026.12.04 20:30;2026.12.10 20:30)
input string InpNewsManual2 = "";                                                                                                     // Danh sách tin nhập tay 2 (dùng khi danh sách 1 quá dài)
input bool   InpBarsOpenChart = true;  // Anh chart: lich su nen co lo thi tu mo chart symbol de terminal tai lich su

//+------------------------------------------------------------------+
//| INPUT TUY CHINH TU XA (Worker -> Server -> Gateway -> EA).       |
//| `input` cua MQL la hang so nen EA chay bang ban sao rv_Inp... : |
//| mac dinh = input; Server gui bo ghi de (P|rev=N;khoa=gia tri)   |
//| thi ap len ban sao (kep lai theo khoang), bao prev=N len Server. |
//| KHONG chinh tu xa: InpAllowTrading, Gateway, Magic, Comment...   |
//+------------------------------------------------------------------+
double rv_InpLotPerOrder;
double rv_InpMaxTotalLots;
int rv_InpMaxAgeSec;
double rv_InpMaxDevPips;
int rv_InpSlippagePts;
bool rv_InpCloseBadFill;
int rv_InpRetrySec;
int rv_InpRetryMaxSec;
bool rv_InpTP3Only;
double rv_InpSLExtend;
double rv_InpTP1Extend;
double rv_InpTP2Extend;
double rv_InpTP3Extend;
bool rv_InpBEEnable;
ENUM_BE_TRIGGER rv_InpBETrigger;
double rv_InpBEOffset;
ENUM_BE_UNIT rv_InpBEUnit;
bool rv_InpBELockProfit;
bool rv_InpMakeupEnable;
int rv_InpMakeupExpirySec;
bool rv_InpUsePauseFilter;
ENUM_TIME_SOURCE rv_InpFilterTimeSource;
bool rv_InpPause1On;
int rv_InpPause1StartH;
int rv_InpPause1StartM;
int rv_InpPause1EndH;
int rv_InpPause1EndM;
bool rv_InpPause2On;
int rv_InpPause2StartH;
int rv_InpPause2StartM;
int rv_InpPause2EndH;
int rv_InpPause2EndM;
bool rv_InpUseNewsFilter;
int rv_InpNewsBeforeMin;
int rv_InpNewsAfterMin;
bool rv_InpNewsCPI;
bool rv_InpNewsFed;
bool rv_InpNewsNFP;
bool rv_InpNewsAllHigh;
double rv_InpRiskPercent;
int rv_InpRiskBase;
bool rv_InpRiskUseMinLot;
int rv_InpRiskFallback;
double rv_InpDailyLossPct;
double rv_InpDailyLossMoney;
int rv_InpDayStartHour;
bool rv_InpDailyLossCloseAll;
// Trang thai gioi han lo trong ngay (cap nhat moi giay trong EntryBlocked -> DailyLossEval).
double g_dlLoss = 0;      // dang lo trong ngay (>= 0)
double g_dlLimit = 0;     // gioi han dang ap (0 = khong bat)
bool   g_dlStop = false;  // true = da cham gioi han: ngung vao lenh moi toi het ngay
ulong  g_dlNextMs = 0;
ulong  g_dlCleanMs = 0;
int g_paramsRev = 0; // rev bo ghi de dang ap (0 = chua ap: dung input cua EA)

//+------------------------------------------------------------------+
//| LOC GIO NGUNG VAO LENH + LOC TIN MANH                            |
//| Chi chan VAO THEM lenh (tin hieu moi, thu lai, bu lenh); KHONG   |
//| dong/sua lenh dang mo. Ack: time_block | news_block (ket qua cuoi,|
//| khong phai loi tam thoi nen Server khong giao lai de bu).        |
//+------------------------------------------------------------------+
datetime g_manNews[];     // tin nhap tay (da parse, theo Nguon gio da chon)
string g_blockWhy = "";   // ly do dang chan (de ghi Comment/log)
bool   g_remoteOff = false; // true = tai khoan nay dang bi TAT tu xa (Worker): Server khong giao tin hieu nao
string g_blockLast = "?"; // trang thai lan truoc (chi Print khi doi)

datetime FtNow() {
    if (rv_InpFilterTimeSource == TIME_SOURCE_UTC)
        return TimeGMT();
    if (rv_InpFilterTimeSource == TIME_SOURCE_SERVER)
        return TimeTradeServer();
    return TimeLocal();
}

bool InMinWindow(int nowMin, int sh, int sm, int eh, int em) {
    int s = MathMax(0, MathMin(23, sh)) * 60 + MathMax(0, MathMin(59, sm));
    int e = MathMax(0, MathMin(23, eh)) * 60 + MathMax(0, MathMin(59, em));
    if (s == e)
        return false; // trung nhau = khong co khung
    if (s < e)
        return (nowMin >= s && nowMin < e);
    return (nowMin >= s || nowMin < e); // qua nua dem (VD 23:00 -> 05:00)
}

string PauseBlockText() {
    if (!rv_InpUsePauseFilter)
        return "";
    datetime ft = FtNow();
    MqlDateTime dt;
    TimeToStruct(ft, dt);
    int m = dt.hour * 60 + dt.min;
    if (rv_InpPause1On && InMinWindow(m, rv_InpPause1StartH, rv_InpPause1StartM, rv_InpPause1EndH, rv_InpPause1EndM))
        return StringFormat("Khung 1 %02d:%02d-%02d:%02d", rv_InpPause1StartH, rv_InpPause1StartM, rv_InpPause1EndH, rv_InpPause1EndM);
    if (rv_InpPause2On && InMinWindow(m, rv_InpPause2StartH, rv_InpPause2StartM, rv_InpPause2EndH, rv_InpPause2EndM))
        return StringFormat("Khung 2 %02d:%02d-%02d:%02d", rv_InpPause2StartH, rv_InpPause2StartM, rv_InpPause2EndH, rv_InpPause2EndM);
    return "";
}

void AddManualNews(string s) {
    StringTrimLeft(s);
    StringTrimRight(s);
    if (s == "")
        return;
    if (StringLen(s) < 16 || StringGetCharacter(s, 4) != '.' || StringGetCharacter(s, 7) != '.') {
        Print("OceanRelay: tin nhap tay sai dinh dang, bo qua: '", s, "' (can yyyy.mm.dd hh:mm)");
        return;
    }
    datetime t = StringToTime(s);
    if (t <= 0) {
        Print("OceanRelay: tin nhap tay khong doc duoc, bo qua: '", s, "'");
        return;
    }
    int k = ArraySize(g_manNews);
    ArrayResize(g_manNews, k + 1);
    g_manNews[k] = t;
}

void ParseManualNews() {
    ArrayResize(g_manNews, 0);
    string all = InpNewsManual1 + ";" + InpNewsManual2;
    string tk[];
    int n = StringSplit(all, ';', tk);
    for (int i = 0; i < n; i++)
        AddManualNews(tk[i]);
    if (ArraySize(g_manNews) > 0)
        Print("OceanRelay: da nap ", ArraySize(g_manNews), " tin nhap tay (theo Nguon gio da chon)");
}

string ManualNewsBlockText() {
    int n = ArraySize(g_manNews);
    if (n == 0)
        return "";
    datetime ft = FtNow();
    int b = MathMax(0, MathMin(720, rv_InpNewsBeforeMin)) * 60, a = MathMax(0, MathMin(720, rv_InpNewsAfterMin)) * 60;
    for (int i = 0; i < n; i++)
        if (ft >= g_manNews[i] - b && ft < g_manNews[i] + a)
            return "Tin nhap tay " + TimeToString(g_manNews[i], TIME_DATE | TIME_MINUTES);
    return "";
}

// ---- Lich kinh te MT5 (gio trong lich = gio server giao dich) ----
datetime g_calT[];
string g_calN[];
ulong g_calNextMs = 0;
string g_calSig = "";

bool NewsNameMatch(string name) {
    string up = name;
    StringToUpper(up);
    if (rv_InpNewsCPI && (StringFind(up, "CPI") >= 0 || StringFind(up, "CONSUMER PRICE") >= 0))
        return true;
    if (rv_InpNewsNFP && (StringFind(up, "NONFARM") >= 0 || StringFind(up, "NON-FARM") >= 0 || StringFind(up, "NFP") >= 0))
        return true;
    if (rv_InpNewsFed && (StringFind(up, "FOMC") >= 0 || StringFind(up, "FED ") >= 0 || StringFind(up, "FEDERAL FUNDS") >= 0 || StringFind(up, "POWELL") >= 0))
        return true;
    if (InpNewsExtraWords != "") {
        string w[];
        int n = StringSplit(InpNewsExtraWords, ';', w);
        for (int i = 0; i < n; i++) {
            string k = w[i];
            StringTrimLeft(k);
            StringTrimRight(k);
            StringToUpper(k);
            if (k != "" && StringFind(up, k) >= 0)
                return true;
        }
    }
    return false;
}

void NewsRefresh() {
    ArrayResize(g_calT, 0);
    ArrayResize(g_calN, 0);
    MqlCalendarValue v[];
    datetime srv = TimeTradeServer();
    ResetLastError();
    int n = CalendarValueHistory(v, srv - 6 * 3600, srv + 48 * 3600, NULL, InpNewsCurrency);
    if (n <= 0) {
        g_calNextMs = GetTickCount64() + 60000; // lich chua dong bo/loi: thu lai sau 1 phut
        if (g_calSig != "ERR")
            Print("OceanRelay: Lich kinh te MT5 chua co du lieu (err=", GetLastError(), ") - chi dung tin nhap tay neu co");
        g_calSig = "ERR";
        return;
    }
    string sig = "";
    for (int i = 0; i < n; i++) {
        MqlCalendarEvent ev;
        if (!CalendarEventById(v[i].event_id, ev))
            continue;
        if (ev.type == CALENDAR_TYPE_HOLIDAY)
            continue;
        bool hit = (rv_InpNewsAllHigh && ev.importance == CALENDAR_IMPORTANCE_HIGH) || NewsNameMatch(ev.name);
        if (!hit)
            continue;
        int k = ArraySize(g_calT);
        ArrayResize(g_calT, k + 1);
        ArrayResize(g_calN, k + 1);
        g_calT[k] = v[i].time;
        g_calN[k] = ev.name;
        sig += (string)(long)v[i].time + ",";
    }
    g_calNextMs = GetTickCount64() + 600000; // lam moi moi 10 phut
    if (sig != g_calSig) {
        g_calSig = sig;
        Print("OceanRelay: Lich tin se tranh (gio server, 48h toi): ", ArraySize(g_calT), " tin");
        for (int i = 0; i < ArraySize(g_calT) && i < 12; i++)
            Print("   ", TimeToString(g_calT[i], TIME_DATE | TIME_MINUTES), "  ", g_calN[i]);
    }
}

string CalendarBlockText() {
    if (GetTickCount64() >= g_calNextMs)
        NewsRefresh();
    int n = ArraySize(g_calT);
    if (n == 0)
        return "";
    datetime srv = TimeTradeServer();
    int b = MathMax(0, MathMin(720, rv_InpNewsBeforeMin)) * 60, a = MathMax(0, MathMin(720, rv_InpNewsAfterMin)) * 60;
    for (int i = 0; i < n; i++)
        if (srv >= g_calT[i] - b && srv < g_calT[i] + a)
            return g_calN[i] + " " + TimeToString(g_calT[i], TIME_MINUTES) + " (gio server)";
    return "";
}

string NewsBlockText() {
    if (!rv_InpUseNewsFilter)
        return "";
    string r = CalendarBlockText();
    if (r != "")
        return r;
    return ManualNewsBlockText();
}

// Tra ve "" = duoc vao lenh | "daily_stop" | "time_block" | "news_block". g_blockWhy = ly do. Print khi trang thai doi.
string EntryBlocked() {
    string code = "";
    g_blockWhy = DailyStopText(); // QUAN LY VON: lo trong ngay cham gioi han (uu tien truoc loc gio/tin)
    if (g_blockWhy != "")
        code = "daily_stop";
    else {
        g_blockWhy = PauseBlockText();
        if (g_blockWhy != "")
            code = "time_block";
        else {
            g_blockWhy = NewsBlockText();
            if (g_blockWhy != "")
                code = "news_block";
        }
    }
    string st = code + "|" + g_blockWhy;
    if (st != g_blockLast) {
        g_blockLast = st;
        if (code != "")
            Print("OceanRelay: NGUNG VAO LENH (", code, ") - ", g_blockWhy);
        else
            Print("OceanRelay: het ngung, duoc vao lenh tro lai");
    }
    return code;
}

string TimeSourceLabel() {
    if (rv_InpFilterTimeSource == TIME_SOURCE_UTC)
        return "gio UTC";
    if (rv_InpFilterTimeSource == TIME_SOURCE_SERVER)
        return "gio Broker";
    return "gio VPS/Local";
}

string BlockLabel() {
    string p = !rv_InpUsePauseFilter ? "TAT" : ((rv_InpPause1On || rv_InpPause2On) ? "BAT" : "BAT (ca 2 khung TAT)");
    string n = !rv_InpUseNewsFilter ? "TAT" : (StringFormat("BAT (-%dp/+%dp)", rv_InpNewsBeforeMin, rv_InpNewsAfterMin));
    return "Loc gio: " + p + " [" + TimeSourceLabel() + "] | Loc tin: " + n + (g_blockWhy != "" ? "  >> DANG NGUNG: " + g_blockWhy : "");
}

string   g_acks = "";            // "12:received,13:received" gui kem o ping ke tiep
ulong    g_seen[64];             // id tin hieu da xu ly (tranh log lap khi Gateway giao lai truoc khi ack toi noi)
int      g_seenN = 0;
ulong    g_nextPingMs = 0;
int      g_fail = 0;
// Hoi nhanh (v0.8.0): nhip timer mili giay, viec moi giay chay theo g_nextSecMs.
bool     g_fastOn = false;       // timer mili giay da bat
ulong    g_nextSecMs = 0;        // lan chay viec moi giay ke tiep
ulong    g_nextFastMs = 0;       // lan hoi nhanh ke tiep
int      g_fastFail = 0;         // so lan hoi nhanh loi lien tiep (gian nhip)
ulong    g_fastOffUntil = 0;     // Gateway cu (404): tam tat hoi nhanh toi luc nay
string   g_last = "chua co tin hieu";
// Nen cho anh chart (v0.10.0): giu toi da MOT cau tra loi cho gui (yeu cau moi nhat thang).
string   g_barsAns = "";         // "id|tfPhut|t,o,h,l,c;..." hoac "id|err|ma"
long     g_barsAnsId = 0;        // 0 = khong co cau tra loi cho gui
ulong    g_barsAnsAt = 0;        // luc tao (GetTickCount64): qua 30 giay chua gui duoc thi bo
// v0.11.0: yeu cau nen dang cho lich su dong bo; symbol/khung da hoi (giu am, toi da 4).
string   g_barsReqLine = "";
long     g_barsReqId = 0;
ulong    g_barsReqAt = 0;
string   g_warmSym[4];
int      g_warmMin[4];
int      g_warmN = 0;
ulong    g_nextWarmMs = 0;
long     g_barsSent[8];          // id da gui toi Gateway thanh cong (Server hoi lai cung id thi khong lam lai)
int      g_barsSentN = 0;
CTrade   g_trade;

// Mot tin hieu dang vao lenh (3 chan TP1/TP2/TP3, hoac 1 chan neu InpTP3Only). Chan nao chua mo duoc vi loi tam thoi se duoc thu lai.
struct RetryJob
  {
   ulong    id;
   bool     buy;
   string   symbol;
   double   entry;
   double   sl;
   double   tp1;
   double   tp2;
   double   tp3;
   double   lot;
   int      n;          // so chan can mo (3, hoac 1 neu InpTP3Only)
   int      seq;        // so thu tu lenh trong ngay (comment OCEAN#seq/TPn), 0 = chua cap
   int      seqDay;
   bool     marked;     // da ghi Global Variable chong mo lap
   int      doneMask;   // bit k = chan k da mo
   int      dropMask;   // bit k = chan k bo han (khong thu lai nua)
   int      pendMask;   // bit k = chan k da DAT BU lenh cho (Limit/Stop), chua khop
   datetime recv;       // gio server luc tin hieu phat ra (= bay gio - tuoi tin hieu): moc tinh han cua lenh bu
   int      tries;
   uint     lastRc;
   string   why;        // ly do (ma ack) khi chua mo du
   ulong    deadlineMs;
   ulong    nextMs;
  };
#define MAX_JOBS 16
RetryJob g_jobs[MAX_JOBS];
int      g_jobN = 0;
int      g_pingN = 0;       // dem nhip ping: cu moi 10 nhip gui kem cfg= (Setup cua EA)

//+------------------------------------------------------------------+
//+------------------------------------------------------------------+
void RvReset()
  {
   rv_InpLotPerOrder = InpLotPerOrder;
   rv_InpMaxTotalLots = InpMaxTotalLots;
   rv_InpMaxAgeSec = InpMaxAgeSec;
   rv_InpMaxDevPips = InpMaxDevPips;
   rv_InpSlippagePts = InpSlippagePts;
   rv_InpCloseBadFill = InpCloseBadFill;
   rv_InpRetrySec = InpRetrySec;
   rv_InpRetryMaxSec = InpRetryMaxSec;
   rv_InpTP3Only = InpTP3Only;
   rv_InpSLExtend = InpSLExtend;
   rv_InpTP1Extend = InpTP1Extend;
   rv_InpTP2Extend = InpTP2Extend;
   rv_InpTP3Extend = InpTP3Extend;
   rv_InpBEEnable = InpBEEnable;
   rv_InpBETrigger = InpBETrigger;
   rv_InpBEOffset = InpBEOffset;
   rv_InpBEUnit = InpBEUnit;
   rv_InpBELockProfit = InpBELockProfit;
   rv_InpMakeupEnable = InpMakeupEnable;
   rv_InpMakeupExpirySec = InpMakeupExpirySec;
   rv_InpUsePauseFilter = InpUsePauseFilter;
   rv_InpFilterTimeSource = InpFilterTimeSource;
   rv_InpPause1On = InpPause1On;
   rv_InpPause1StartH = InpPause1StartH;
   rv_InpPause1StartM = InpPause1StartM;
   rv_InpPause1EndH = InpPause1EndH;
   rv_InpPause1EndM = InpPause1EndM;
   rv_InpPause2On = InpPause2On;
   rv_InpPause2StartH = InpPause2StartH;
   rv_InpPause2StartM = InpPause2StartM;
   rv_InpPause2EndH = InpPause2EndH;
   rv_InpPause2EndM = InpPause2EndM;
   rv_InpUseNewsFilter = InpUseNewsFilter;
   rv_InpNewsBeforeMin = InpNewsBeforeMin;
   rv_InpNewsAfterMin = InpNewsAfterMin;
   rv_InpNewsCPI = InpNewsCPI;
   rv_InpNewsFed = InpNewsFed;
   rv_InpNewsNFP = InpNewsNFP;
   rv_InpNewsAllHigh = InpNewsAllHigh;
   rv_InpRiskPercent = InpRiskPercent;
   rv_InpRiskBase = InpRiskBase;
   rv_InpRiskUseMinLot = InpRiskUseMinLot;
   rv_InpRiskFallback = InpRiskFallback;
   rv_InpDailyLossPct = InpDailyLossPct;
   rv_InpDailyLossMoney = InpDailyLossMoney;
   rv_InpDayStartHour = InpDayStartHour;
   rv_InpDailyLossCloseAll = InpDailyLossCloseAll;
  }
double RvD(string v, double lo, double hi) { double x = StringToDouble(v); if(x < lo) x = lo; if(x > hi) x = hi; return x; }
int    RvI(string v, int lo, int hi) { int x = (int)StringToInteger(v); if(x < lo) x = lo; if(x > hi) x = hi; return x; }
bool   RvB(string v) { return StringToInteger(v) != 0; }

// true = khoa duoc phep chinh tu xa (khoa la bi bo qua).
bool RvSet(string k, string v)
  {
   if(k == "InpLotPerOrder") rv_InpLotPerOrder = RvD(v, 0.01, 100);
   else if(k == "InpMaxTotalLots") rv_InpMaxTotalLots = RvD(v, 0.01, 1000);
   else if(k == "InpMaxAgeSec") rv_InpMaxAgeSec = RvI(v, 1, 3600);
   else if(k == "InpMaxDevPips") rv_InpMaxDevPips = RvD(v, 0, 1000);
   else if(k == "InpSlippagePts") rv_InpSlippagePts = RvI(v, 0, 1000);
   else if(k == "InpCloseBadFill") rv_InpCloseBadFill = RvB(v);
   else if(k == "InpRetrySec") rv_InpRetrySec = RvI(v, 1, 60);
   else if(k == "InpRetryMaxSec") rv_InpRetryMaxSec = RvI(v, 1, 600);
   else if(k == "InpTP3Only") rv_InpTP3Only = RvB(v);
   else if(k == "InpSLExtend") rv_InpSLExtend = RvD(v, -1000, 1000);
   else if(k == "InpTP1Extend") rv_InpTP1Extend = RvD(v, -1000, 1000);
   else if(k == "InpTP2Extend") rv_InpTP2Extend = RvD(v, -1000, 1000);
   else if(k == "InpTP3Extend") rv_InpTP3Extend = RvD(v, -1000, 1000);
   else if(k == "InpBEEnable") rv_InpBEEnable = RvB(v);
   else if(k == "InpBETrigger") rv_InpBETrigger = (ENUM_BE_TRIGGER)RvI(v, 1, 2);
   else if(k == "InpBEOffset") rv_InpBEOffset = RvD(v, 0, 1000);
   else if(k == "InpBEUnit") rv_InpBEUnit = (ENUM_BE_UNIT)RvI(v, 0, 1);
   else if(k == "InpBELockProfit") rv_InpBELockProfit = RvB(v);
   else if(k == "InpMakeupEnable") rv_InpMakeupEnable = RvB(v);
   else if(k == "InpMakeupExpirySec") rv_InpMakeupExpirySec = RvI(v, 30, 1800);
   else if(k == "InpUsePauseFilter") rv_InpUsePauseFilter = RvB(v);
   else if(k == "InpFilterTimeSource") rv_InpFilterTimeSource = (ENUM_TIME_SOURCE)RvI(v, 0, 2);
   else if(k == "InpPause1On") rv_InpPause1On = RvB(v);
   else if(k == "InpPause1StartH") rv_InpPause1StartH = RvI(v, 0, 23);
   else if(k == "InpPause1StartM") rv_InpPause1StartM = RvI(v, 0, 59);
   else if(k == "InpPause1EndH") rv_InpPause1EndH = RvI(v, 0, 23);
   else if(k == "InpPause1EndM") rv_InpPause1EndM = RvI(v, 0, 59);
   else if(k == "InpPause2On") rv_InpPause2On = RvB(v);
   else if(k == "InpPause2StartH") rv_InpPause2StartH = RvI(v, 0, 23);
   else if(k == "InpPause2StartM") rv_InpPause2StartM = RvI(v, 0, 59);
   else if(k == "InpPause2EndH") rv_InpPause2EndH = RvI(v, 0, 23);
   else if(k == "InpPause2EndM") rv_InpPause2EndM = RvI(v, 0, 59);
   else if(k == "InpUseNewsFilter") rv_InpUseNewsFilter = RvB(v);
   else if(k == "InpNewsBeforeMin") rv_InpNewsBeforeMin = RvI(v, 0, 720);
   else if(k == "InpNewsAfterMin") rv_InpNewsAfterMin = RvI(v, 0, 720);
   else if(k == "InpNewsCPI") rv_InpNewsCPI = RvB(v);
   else if(k == "InpNewsFed") rv_InpNewsFed = RvB(v);
   else if(k == "InpNewsNFP") rv_InpNewsNFP = RvB(v);
   else if(k == "InpNewsAllHigh") rv_InpNewsAllHigh = RvB(v);
   else if(k == "InpRiskPercent") rv_InpRiskPercent = RvD(v, 0, 20);
   else if(k == "InpRiskBase") rv_InpRiskBase = RvI(v, 0, 1);
   else if(k == "InpRiskUseMinLot") rv_InpRiskUseMinLot = RvB(v);
   else if(k == "InpRiskFallback") rv_InpRiskFallback = RvI(v, 0, 1);
   else if(k == "InpDailyLossPct") rv_InpDailyLossPct = RvD(v, 0, 100);
   else if(k == "InpDailyLossMoney") rv_InpDailyLossMoney = RvD(v, 0, 100000000);
   else if(k == "InpDayStartHour") rv_InpDayStartHour = RvI(v, 0, 23);
   else if(k == "InpDailyLossCloseAll") rv_InpDailyLossCloseAll = RvB(v);
   else return false;
   return true;
  }

// kv = "rev=N;khoa=gia tri;..." (da duoc Gateway kiem). Chi ap khi rev khac rev dang ap; khoa khong co trong kv = quay ve input cua EA.
void ApplyRemoteParams(string kv)
  {
   string p[];
   int n = StringSplit(kv, ';', p);
   int rev = 0;
   for(int i = 0; i < n; i++)
      if(StringFind(p[i], "rev=") == 0) rev = (int)StringToInteger(StringSubstr(p[i], 4));
   if(rev <= 0 || rev == g_paramsRev) return;
   RvReset();
   int cnt = 0;
   for(int j = 0; j < n; j++)
     {
      int eq = StringFind(p[j], "=");
      if(eq <= 0) continue;
      string key = StringSubstr(p[j], 0, eq);
      if(key == "rev") continue;
      if(RvSet(key, StringSubstr(p[j], eq + 1))) cnt++;
     }
   g_trade.SetDeviationInPoints(rv_InpSlippagePts);
   g_paramsRev = rev;
   g_pingN = 0; // gui cfg= moi ngay o nhip ping ke tiep de Server/Worker thay gia tri dang dung
   Print("OceanRelay: ap input tu xa rev=", rev, " (", cnt, " gia tri ghi de)");
  }

int OnInit()
  {
   RvReset();
   if(MQLInfoInteger(MQL_TESTER)) { Print("OceanRelay: khong chay trong Strategy Tester."); return INIT_FAILED; }
   // Hoi nhanh: timer mili giay (MT5 phat toi da ~1 lan/10-16 ms; su kien Timer khong don hang doi). Loi thi quay ve timer 1 giay.
   g_fastOn = false;
   if(InpFastPollMs > 0)
     {
      g_fastOn = EventSetMillisecondTimer((int)MathMax(50, MathMin(1000, InpFastPollMs)));
      if(!g_fastOn) Print("OceanRelay: EventSetMillisecondTimer that bai, dung nhip 1 giay");
     }
   if(!g_fastOn && !EventSetTimer(1)) { Print("OceanRelay: EventSetTimer that bai"); return INIT_FAILED; }
   g_nextSecMs = 0;
   g_fastFail = 0;
   g_fastOffUntil = 0;
   // Tre ngau nhien 0-2 giay truoc ping dau de nhieu EA khong ban cung luc.
   g_nextPingMs = GetTickCount64() + (ulong)(MathRand() % 2000);
   g_trade.SetExpertMagicNumber(InpMagic);
   g_trade.SetDeviationInPoints(rv_InpSlippagePts);
   g_trade.SetAsyncMode(false);
   ParseManualNews();
   Print("OceanRelay ", EA_VER, " san sang. Gateway=", InpGateway, InpAllowTrading ? " | DANH LENH: BAT" : " | DANH LENH: TAT (chi theo doi)",
         " | BREAKEVEN: ", BeLabel(), " | SL->TP1: ", T1Label(),
         " | BU LENH: ", MakeupLabel(), " | ", BlockLabel(),
         " | SAI SO GIA: ", rv_InpMaxDevPips > 0 ? DoubleToString(rv_InpMaxDevPips, 1) + " pip" : "khong kiem",
         " | RETRY: moi ", IntegerToString(rv_InpRetrySec), "s, toi da ", IntegerToString(rv_InpRetryMaxSec), "s");
   if(InpAllowTrading && !TerminalInfoInteger(TERMINAL_TRADE_ALLOWED)) Print("OceanRelay: CANH BAO - Algo Trading dang tat tren terminal.");
   return INIT_SUCCEEDED;
  }

void OnDeinit(const int reason) { EventKillTimer(); Comment(""); }

void OnTimer()
  {
    ulong now = GetTickCount64();
    // Timer co the chay moi 250 ms (hoi nhanh): viec moi giay van giu nhip 1 giay.
    if (now >= g_nextSecMs)
      {
        g_nextSecMs = now + 1000;
        EntryBlocked();    // moi giay: cap nhat trang thai loc gio/tin (log khi doi, lam moi lich tin)
        ProcessRetries();  // moi giay: thu lai cac chan lenh chua mo duoc (mat ket noi may chu giao dich...)
        CleanupPending();  // moi giay: huy lenh bu qua han (lop du phong ngoai han cua san)
        ManageBreakEven(); // moi giay, doc lap voi nhip ping Gateway
        ManageSlToTP1();   // moi giay: TP2 chot -> doi SL lenh TP3 ve TP1 (neu bat InpSLToTP1AfterTP2)
        BarsRetry();       // moi giay: yeu cau nen dang cho lich su dong bo + giu am lich su (v0.11.0)
        now = GetTickCount64();
      }
    if (now < g_nextPingMs)
      {
        if (g_fastOn && g_fail == 0 && now >= g_fastOffUntil && now >= g_nextFastMs)
            FastPoll();
        return;
      }
    int gap = MathMax(1, InpPingSec) * 1000;
    // Gateway hong: giãn nhip toi da 15 giay de khong spam.
    if (g_fail > 0)
        gap = MathMin(15000, gap * (1 + g_fail));
    g_nextPingMs = now + (ulong)gap;
    Ping();
  }

//+------------------------------------------------------------------+
//| Gom lenh dang mo: ticket,symbol,side,vol,open,sl,tp,profit;...  |
//+------------------------------------------------------------------+
string BuildPositions()
  {
   string s = "";
   int n = MathMin(PositionsTotal(), 50);
   for(int i = 0; i < n; i++)
     {
      ulong tk = PositionGetTicket(i);
      if(tk == 0 || !PositionSelectByTicket(tk)) continue;
      string side = (PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY) ? "buy" : "sell";
      string sym = PositionGetString(POSITION_SYMBOL);
      StringReplace(sym, ",", "_"); StringReplace(sym, ";", "_");
      s += StringFormat("%I64u,%s,%s,%.2f,%s,%s,%s,%.2f;", tk, sym, side,
            PositionGetDouble(POSITION_VOLUME),
            DoubleToString(PositionGetDouble(POSITION_PRICE_OPEN), (int)SymbolInfoInteger(PositionGetString(POSITION_SYMBOL), SYMBOL_DIGITS)),
            DoubleToString(PositionGetDouble(POSITION_SL), (int)SymbolInfoInteger(PositionGetString(POSITION_SYMBOL), SYMBOL_DIGITS)),
            DoubleToString(PositionGetDouble(POSITION_TP), (int)SymbolInfoInteger(PositionGetString(POSITION_SYMBOL), SYMBOL_DIGITS)),
            PositionGetDouble(POSITION_PROFIT));
     }
   return s;
  }

//+------------------------------------------------------------------+
//| v0.9.0: lich su lenh da dong cho anh tong ket loi nhuan.         |
//| Cac vi the co lenh ra trong ~26 gio qua (moi nhat truoc, toi da  |
//| 100): ticket,symbol,side,vol,open,close,openUTC,closeUTC,profit, |
//| ea; ea = 1 neu lenh vao co magic = InpMagic (lenh theo Indicator)|
//| 0 = lenh tay hoac EA khac.                                       |
//| profit = loi nhuan + swap + phi cua ca lenh vao va lenh ra.      |
//| Gio doi ve UTC (gio san - do lech, lam tron 30 phut).            |
//+------------------------------------------------------------------+
int g_dealsN = 0;          // dem nhip ping: moi 15 nhip gui kem dl=
int g_lastPosCount = -1;   // so vi the lan ping truoc: giam (vua dong lenh) thi gui dl= ngay

long ServerUtcOffset()
  {
   long off = (long)TimeTradeServer() - (long)TimeGMT();
   return (long)MathRound(off / 1800.0) * 1800;
  }

string BuildDeals()
  {
   datetime to = TimeTradeServer() + 3600;
   datetime from = to - 27 * 3600;
   if(!HistorySelect(from, to)) return "";
   long off = ServerUtcOffset();
   ulong ids[];
   int nIds = 0;
   int total = HistoryDealsTotal();
   for(int i = total - 1; i >= 0 && nIds < 100; i--)
     {
      ulong dt = HistoryDealGetTicket(i);
      if(dt == 0) continue;
      long entry = HistoryDealGetInteger(dt, DEAL_ENTRY);
      if(entry != DEAL_ENTRY_OUT && entry != DEAL_ENTRY_OUT_BY && entry != DEAL_ENTRY_INOUT) continue;
      long ty = HistoryDealGetInteger(dt, DEAL_TYPE);
      if(ty != DEAL_TYPE_BUY && ty != DEAL_TYPE_SELL) continue;
      ulong pid = (ulong)HistoryDealGetInteger(dt, DEAL_POSITION_ID);
      if(pid == 0) continue;
      bool seen = false;
      for(int k = 0; k < nIds; k++)
         if(ids[k] == pid) { seen = true; break; }
      if(seen) continue;
      ArrayResize(ids, nIds + 1);
      ids[nIds] = pid;
      nIds++;
     }
   string s = "";
   for(int k = 0; k < nIds; k++)
     {
      if(!HistorySelectByPosition(ids[k])) continue;
      int n = HistoryDealsTotal();
      string sym = "";
      string side = "";
      double inVol = 0, inPx = 0, outVol = 0, outPx = 0, profit = 0;
      datetime tOpen = 0, tClose = 0;
      int isEa = 0;
      for(int j = 0; j < n; j++)
        {
         ulong dt = HistoryDealGetTicket(j);
         if(dt == 0) continue;
         long ty = HistoryDealGetInteger(dt, DEAL_TYPE);
         if(ty != DEAL_TYPE_BUY && ty != DEAL_TYPE_SELL) continue;
         long entry = HistoryDealGetInteger(dt, DEAL_ENTRY);
         double v = HistoryDealGetDouble(dt, DEAL_VOLUME);
         double px = HistoryDealGetDouble(dt, DEAL_PRICE);
         datetime t = (datetime)HistoryDealGetInteger(dt, DEAL_TIME);
         profit += HistoryDealGetDouble(dt, DEAL_PROFIT) + HistoryDealGetDouble(dt, DEAL_SWAP) + HistoryDealGetDouble(dt, DEAL_COMMISSION);
         if(entry == DEAL_ENTRY_IN)
           {
            if(sym == "")
              {
               sym = HistoryDealGetString(dt, DEAL_SYMBOL);
               side = (ty == DEAL_TYPE_BUY) ? "buy" : "sell";
               if(HistoryDealGetInteger(dt, DEAL_MAGIC) == InpMagic) isEa = 1;
              }
            inPx += px * v;
            inVol += v;
            if(tOpen == 0 || t < tOpen) tOpen = t;
           }
         else
           {
            outPx += px * v;
            outVol += v;
            if(t > tClose) tClose = t;
           }
        }
      if(outVol <= 0 || tClose == 0 || sym == "") continue;
      int dg = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
      if(dg <= 0) dg = 5;
      string symOut = sym;
      StringReplace(symOut, ",", "_");
      StringReplace(symOut, ";", "_");
      long oUtc = (tOpen > 0) ? ((long)tOpen - off) : 0;
      long cUtc = (long)tClose - off;
      s += StringFormat("%I64u,%s,%s,%.2f,%s,%s,%I64d,%I64d,%.2f,%d;", ids[k], symOut, side, outVol,
            DoubleToString(inVol > 0 ? inPx / inVol : 0, dg), DoubleToString(outPx / outVol, dg), oUtc, cUtc, profit, isEa);
     }
   return s;
  }

//+------------------------------------------------------------------+
void Ping()
  {
   string body = "";
   body += "login=" + (string)AccountInfoInteger(ACCOUNT_LOGIN) + "\n";
   body += "server=" + AccountInfoString(ACCOUNT_SERVER) + "\n";
   if(InpTerminalId != "") body += "tid=" + InpTerminalId + "\n";
   body += "bal=" + DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 2) + "\n";
   body += "eq=" + DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY), 2) + "\n";
   body += "mg=" + DoubleToString(AccountInfoDouble(ACCOUNT_MARGIN), 2) + "\n";
   body += "fm=" + DoubleToString(AccountInfoDouble(ACCOUNT_MARGIN_FREE), 2) + "\n";
   body += "ver=" + EA_VER + "\n";
   body += "prev=" + IntegerToString(g_paramsRev) + "\n";
   // Canh bao suc khoe (Telegram): Algo Trading tat (chi bao khi EA dang duoc phep vao lenh) va mat ket noi may chu san.
   body += "algo=" + ((!InpAllowTrading || (TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) && MQLInfoInteger(MQL_TRADE_ALLOWED))) ? "1" : "0") + "\n";
   body += "conn=" + (TerminalInfoInteger(TERMINAL_CONNECTED) ? "1" : "0") + "\n";
   body += "pos=" + BuildPositions() + "\n";
   body += "ord=" + BuildOrders() + "\n";
   // Anh tong ket loi nhuan: tien te tai khoan + lenh da dong (moi 15 nhip, hoac ngay khi vua dong lenh).
   body += "cur=" + AccountInfoString(ACCOUNT_CURRENCY) + "\n";
   int posNow = PositionsTotal();
   if(g_dealsN % 15 == 0 || (g_lastPosCount >= 0 && posNow < g_lastPosCount)) body += "dl=" + BuildDeals() + "\n";
   g_lastPosCount = posNow;
   g_dealsN++;
   if(g_pingN % 10 == 0) body += "cfg=" + BuildCfg() + "\n";
   g_pingN++;
   // v0.10.0: bao Gateway EA hieu dong C| (yeu cau nen), kem cau tra loi nen dang cho gui (neu co).
   body += "cap=bars,mt5\n";
   string barsKv = BarsKv();
   long sentBars = (barsKv != "") ? g_barsAnsId : 0;
   body += barsKv;
   body += "acks=" + g_acks + "\n";
   string sentAcks = g_acks;

   char data[], result[];
   string rh;
   int n = StringToCharArray(body, data, 0, WHOLE_ARRAY, CP_UTF8);
   if(n > 0) ArrayResize(data, n - 1); // bo ky tu NUL cuoi
   ResetLastError();
   int code = WebRequest("POST", InpGateway + "/v1/ping", "Content-Type: text/plain\r\n", InpTimeoutMs, data, result, rh);
   if(code != 200)
     {
      g_fail++;
      if(g_fail == 1 || g_fail % 20 == 0)
         Print("OceanRelay: Gateway loi, HTTP=", code, " err=", GetLastError(), " (kiem tra Allow WebRequest va Gateway)");
      UpdateComment(false);
      return;
     }
   g_fail = 0;
   // Gateway da nhan ack nay: bo khoi danh sach (chi bo phan da gui, giu phan phat sinh them).
   if(sentAcks != "" && StringFind(g_acks, sentAcks) == 0) g_acks = StringSubstr(g_acks, StringLen(sentAcks));
   if(StringLen(g_acks) > 0 && StringGetCharacter(g_acks, 0) == ',') g_acks = StringSubstr(g_acks, 1);
   BarsDelivered(sentBars);
   HandleResponse(CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8));
   UpdateComment(true);
  }

//+------------------------------------------------------------------+
//| Hoi nhanh (v0.8.0): goi tin nhe /v1/poll, chi login/server/tid + |
//| ack. Gateway tra "OK\nF|0" (khong co gi moi, tra tu bo nho) hoac |
//| "OK\nF|1" + cac dong tin hieu nhu /v1/ping. Vi tri, lenh cho, so |
//| du van di bang ping day du moi InpPingSec giay.                  |
//+------------------------------------------------------------------+
void FastPoll()
  {
   string body = "";
   body += "login=" + (string)AccountInfoInteger(ACCOUNT_LOGIN) + "\n";
   body += "server=" + AccountInfoString(ACCOUNT_SERVER) + "\n";
   if(InpTerminalId != "") body += "tid=" + InpTerminalId + "\n";
   // v0.10.0: cau tra loi nen dang cho gui di kem lan hoi nhanh ke tiep (goi lon hon nen cho them thoi gian nhu ping day du).
   string barsKv = BarsKv();
   long sentBars = (barsKv != "") ? g_barsAnsId : 0;
   body += barsKv;
   body += "acks=" + g_acks + "\n";
   string sentAcks = g_acks;
   int tmo = (sentBars != 0) ? (int)MathMax(InpFastTimeoutMs, InpTimeoutMs) : InpFastTimeoutMs;

   char data[], result[];
   string rh;
   int n = StringToCharArray(body, data, 0, WHOLE_ARRAY, CP_UTF8);
   if(n > 0) ArrayResize(data, n - 1); // bo ky tu NUL cuoi
   ResetLastError();
   int code = WebRequest("POST", InpGateway + "/v1/poll", "Content-Type: text/plain\r\n", tmo, data, result, rh);
   ulong now = GetTickCount64();
   if(code == 404)
     {
      // Gateway doi cu chua co /v1/poll: dung nhip ping cu, 5 phut sau thu lai (Gateway co the vua duoc cap nhat).
      if(g_fastOffUntil == 0) Print("OceanRelay: Gateway chua ho tro hoi nhanh (/v1/poll), dung nhip ping ", MathMax(1, InpPingSec), " giay");
      g_fastOffUntil = now + 300000;
      return;
     }
   if(code != 200)
     {
      // Loi/het thoi gian: gian nhip hoi nhanh (toi da 5 giay); ping day du van chay va bao loi nhu cu.
      g_fastFail++;
      g_nextFastMs = now + (ulong)MathMin(5000, (int)MathMax(50, InpFastPollMs) * (1 << (int)MathMin(g_fastFail, 5)));
      return;
     }
   if(g_fastFail >= 3 || g_fastOffUntil > 0) Print("OceanRelay: hoi nhanh hoat dong (moi ", MathMax(50, MathMin(1000, InpFastPollMs)), " ms)");
   g_fastFail = 0;
   g_fastOffUntil = 0;
   g_nextFastMs = 0;
   if(sentAcks != "" && StringFind(g_acks, sentAcks) == 0) g_acks = StringSubstr(g_acks, StringLen(sentAcks));
   if(StringLen(g_acks) > 0 && StringGetCharacter(g_acks, 0) == ',') g_acks = StringSubstr(g_acks, 1);
   BarsDelivered(sentBars);
   string text = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   // "F|1" = Gateway vua hoi Server: noi dung day du nhu /v1/ping (ke ca trang thai tat tu xa R|0). "F|0" = khong co gi moi.
   if(StringFind(text, "OK\nF|1") == 0) { HandleResponse(text); UpdateComment(true); }
  }

//+------------------------------------------------------------------+
//| v0.10.0: NEN CHO ANH CHART. Gateway gui dong C|id|SYMBOL|TF|N    |
//| (Server can nen de ve anh chart cho tin hieu Entry). EA tra o lan|
//| hoi KE TIEP (hoi nhanh hoac ping day du) bang khoa bars=:        |
//|  id|tfPhut|t,o,h,l,c;t,o,h,l,c;...  nen cu truoc, nen dang chay  |
//|  o cuoi, t = gio mo nen UTC (giay), gia theo so le cua symbol;   |
//|  loi: id|err|ma (no_symbol | no_data | bad_tf).                  |
//| Khung khong co tren MT5 (VD M7) thi lay khung lon nhat chia het, |
//| so nen x (khung muon / khung dung), toi da 1000; Server tu gop.  |
//| Gui loi (WebRequest loi) thi giu va gui lai toi da 30 giay.      |
//+------------------------------------------------------------------+
// "M3" -> 3, "H4" -> 240, "D1"/"1D"/"D" -> 1440, "W1"/"1W" -> 10080, "MN1" -> 43200, "15" -> 15. 0 = khong hieu.
int BarsTfMinutes(string tf)
  {
   string s = tf;
   StringToUpper(s);
   int len = StringLen(s);
   if(len == 0 || len > 8) return 0;
   if(StringFind(s, "MN") == 0) return 43200;
   ushort c0 = StringGetCharacter(s, 0);
   ushort cl = StringGetCharacter(s, len - 1);
   string num = s;
   int mult = 1;
   if(c0 == 'M' || c0 == 'H' || c0 == 'D' || c0 == 'W')
     {
      num = StringSubstr(s, 1);
      if(c0 == 'H') mult = 60;
      else if(c0 == 'D') mult = 1440;
      else if(c0 == 'W') mult = 10080;
     }
   else if(cl == 'H' || cl == 'D' || cl == 'W') // kieu TradingView: 4H, 1D, 1W
     {
      num = StringSubstr(s, 0, len - 1);
      if(cl == 'H') mult = 60;
      else if(cl == 'D') mult = 1440;
      else mult = 10080;
     }
   if(num == "") num = "1"; // "D", "W"
   int nl = StringLen(num);
   if(nl > 5) return 0;
   for(int i = 0; i < nl; i++)
     {
      ushort c = StringGetCharacter(num, i);
      if(c < '0' || c > '9') return 0;
     }
   long v = StringToInteger(num) * mult;
   if(v <= 0 || v > 43200) return 0;
   return (int)v;
  }

// Khung MT5 theo so phut (chi goi voi gia tri co trong danh sach cua BuildBars).
ENUM_TIMEFRAMES BarsPeriod(int m)
  {
   switch(m)
     {
      case 2:     return PERIOD_M2;
      case 3:     return PERIOD_M3;
      case 4:     return PERIOD_M4;
      case 5:     return PERIOD_M5;
      case 6:     return PERIOD_M6;
      case 10:    return PERIOD_M10;
      case 12:    return PERIOD_M12;
      case 15:    return PERIOD_M15;
      case 20:    return PERIOD_M20;
      case 30:    return PERIOD_M30;
      case 60:    return PERIOD_H1;
      case 120:   return PERIOD_H2;
      case 180:   return PERIOD_H3;
      case 240:   return PERIOD_H4;
      case 360:   return PERIOD_H6;
      case 480:   return PERIOD_H8;
      case 720:   return PERIOD_H12;
      case 1440:  return PERIOD_D1;
      case 10080: return PERIOD_W1;
     }
   return PERIOD_M1;
  }

// Do lech gio san - UTC (giay), lam tron 30 phut (dong ho VPS lech toi 15 phut van dung). TimeGMT tinh tu dong ho may VPS (co DST);
// TimeTradeServer = gio san tinh lien tuc (TimeCurrent la gio tick cuoi, dung yen cuoi tuan/khi khong co gia nen khong dung o day).
long BarsUtcOffset()
  {
   long off = (long)TimeTradeServer() - (long)TimeGMT();
   return (long)MathRound(off / 1800.0) * 1800;
  }

// Khung MT5 dung de lay nen cho khung muon (khung lon nhat chia het).
int BarsUseMin(int wantMin)
  {
   int mins[] = {10080, 1440, 720, 480, 360, 240, 180, 120, 60, 30, 20, 15, 12, 10, 6, 5, 4, 3, 2, 1};
   for(int i = 0; i < ArraySize(mins); i++)
      if(wantMin % mins[i] == 0) return mins[i];
   return 1;
  }

// Giu am lich su symbol/khung (v0.11.0): them vao danh sach, doc nen moi 30 giay.
void BarsWarmAdd(string sym, int useMin)
  {
   for(int i = 0; i < g_warmN; i++)
      if(g_warmSym[i] == sym && g_warmMin[i] == useMin) return;
   if(g_warmN < 4) g_warmN++;
   for(int k = g_warmN - 1; k > 0; k--) { g_warmSym[k] = g_warmSym[k - 1]; g_warmMin[k] = g_warmMin[k - 1]; }
   g_warmSym[0] = sym;
   g_warmMin[0] = useMin;
  }

// Tu tin hieu Entry (S|): giu am symbol + khung cua tin hieu.
void BarsWarmSignal(string want, string tf)
  {
   int wantMin = BarsTfMinutes(tf);
   if(wantMin <= 0) return;
   string sym = ResolveSymbol(want);
   if(sym == "") return;
   BarsWarmAdd(sym, BarsUseMin(wantMin));
  }

void BarsWarmTick()
  {
   ulong now = GetTickCount64();
   if(g_warmN == 0 || now < g_nextWarmMs) return;
   g_nextWarmMs = now + 30000;
   for(int i = 0; i < g_warmN; i++) iTime(g_warmSym[i], BarsPeriod(g_warmMin[i]), 0);
  }

// Khoang thieu nen [fromUtc, toUtc) co phai luc thi truong nghi (giong isMarketBreak cua Server).
bool BarsIsBreak(long fromUtc, long toUtc)
  {
   if(toUtc <= fromUtc) return true;
   long sod = (fromUtc / 86400) * 86400;
   MqlDateTime d;
   TimeToStruct((datetime)fromUtc, d);
   int add = (8 - d.day_of_week) % 7;
   if(add == 0) add = 7;
   long monday = sod + (long)add * 86400;
   long friEve = monday - 3 * 86400 - 4 * 3600;
   if(fromUtc >= friEve && toUtc <= monday) return true;
   if(((d.mon == 12 && (d.day == 25 || (d.day == 24 && d.hour >= 20))) || (d.mon == 1 && d.day == 1) || (d.mon == 12 && d.day == 31 && d.hour >= 20)) && toUtc - fromUtc <= 2 * 86400) return true;
   if(toUtc - fromUtc <= 9000)
     {
      long a = fromUtc - sod;
      long b = toUtc - sod;
      if(a >= 73800 && b <= 84600) return true;
     }
   return false;
  }

// Lich su co lo (thieu > 1 nen giua chung, khong phai luc thi truong nghi).
bool BarsHasHole(MqlRates &r[], int got, int useMin, long off)
  {
   if(useMin >= 240) return false;
   long span = (long)useMin * 60;
   for(int k = 1; k < got; k++)
     {
      long a = (long)r[k - 1].time;
      long b = (long)r[k].time;
      long missing = (b - a) / span - 1;
      if(missing > 1 && !BarsIsBreak(a + span - off, b - off)) return true;
     }
   return false;
  }

// Lich su co lo: mo chart symbol/khung do (moi cap mot lan) de terminal tai doan thieu.
string g_openedCharts = "";
void BarsOpenChart(string sym, int useMin)
  {
   if(!InpBarsOpenChart) return;
   ENUM_TIMEFRAMES per = BarsPeriod(useMin);
   string key = sym + "/" + IntegerToString(useMin) + ";";
   if(StringFind(g_openedCharts, key) >= 0) return;
   long id = ChartFirst();
   while(id >= 0)
     {
      if(ChartSymbol(id) == sym && ChartPeriod(id) == per) { g_openedCharts += key; return; }
      id = ChartNext(id);
     }
   long nid = ChartOpen(sym, per);
   g_openedCharts += key;
   Print("OceanRelay anh chart: lich su ", sym, " M", useMin, " co lo, da mo chart de terminal tai lich su (id ", nid, ")");
  }

// Tra "tfPhut|t,o,h,l,c;...;@,off,bnow,gmt,tick,sync" hoac "err|ma". synced = terminal bao dong bo va nen cuoi chua tick cuoi.
// Dong @ co 6 truong: Gateway doi cu bo qua nhu dong nen hong.
string BuildBars(string want, string tf, int n, bool &synced)
  {
   synced = false;
   int wantMin = BarsTfMinutes(tf);
   if(wantMin <= 0) return "err|bad_tf";
   int useMin = BarsUseMin(wantMin);
   string sym = ResolveSymbol(want);
   if(sym == "" || !SymbolSelect(sym, true)) return "err|no_symbol";
   BarsWarmAdd(sym, useMin);
   long want2 = (long)n * (wantMin / useMin);
   int cnt = (int)((want2 > 1000) ? 1000 : want2);
   if(cnt < 1) cnt = 1;
   ENUM_TIMEFRAMES per = BarsPeriod(useMin);
   MqlRates r[];
   ArraySetAsSeries(r, false); // r[0] = nen cu nhat
   ResetLastError();
   int got = CopyRates(sym, per, 0, cnt, r);
   if(got <= 0) return "err|no_data"; // lich su chua tai xong: lan hoi sau (id moi) se co
   bool ser = (bool)SeriesInfoInteger(sym, per, SERIES_SYNCHRONIZED);
   int dg = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
   if(dg < 0 || dg > 8) dg = 5;
   datetime tick = (datetime)SymbolInfoInteger(sym, SYMBOL_TIME);
   datetime lastT = r[got - 1].time;
   synced = ser && tick > 0 && lastT <= tick && tick < lastT + useMin * 60;
   datetime bnow = TimeTradeServer();
   datetime gmt = TimeGMT();
   long off = (long)MathRound(((long)bnow - (long)gmt) / 1800.0) * 1800;
   // Lich su co lo: KHONG tu ket luan (Server kiem lo theo lich nghi cua thi truong); chi mo chart de terminal tai doan thieu.
   if(BarsHasHole(r, got, useMin, off)) BarsOpenChart(sym, useMin);
   string txt = IntegerToString(useMin) + "|";
   string chunk = "";
   for(int k = 0; k < got; k++)
     {
      StringAdd(chunk, IntegerToString((long)r[k].time - off) + "," + DoubleToString(r[k].open, dg) + "," + DoubleToString(r[k].high, dg) + ","
                + DoubleToString(r[k].low, dg) + "," + DoubleToString(r[k].close, dg) + ";");
      // Ghep theo khoi 50 nen: tranh chep lai ca chuoi dai o moi nen.
      if((k + 1) % 50 == 0) { StringAdd(txt, chunk); chunk = ""; }
     }
   StringAdd(txt, chunk);
   StringAdd(txt, "@," + IntegerToString(off) + "," + IntegerToString((long)bnow) + "," + IntegerToString((long)gmt) + "," + IntegerToString((long)tick) + "," + (synced ? "1" : "0"));
   return txt;
  }

bool BarsWasSent(long id)
  {
   for(int i = 0; i < g_barsSentN; i++) if(g_barsSent[i] == id) return true;
   return false;
  }

// Dong "C|id|SYMBOL|TF|N": tinh nen, gui o lan hoi ke tiep. Lich su chua dong bo thi thu lai moi giay (OnTimer, BarsRetry) toi 4 giay
// roi gui ban dang co (dong @ bao chua dong bo: Server khong ve nen sai, xin lai id moi). Yeu cau moi thay yeu cau cu.
void OnBarsRequest(string line)
  {
   string f[];
   if(StringSplit(line, '|', f) < 5) return;
   long id = StringToInteger(f[1]);
   if(id <= 0 || id == g_barsAnsId || id == g_barsReqId || BarsWasSent(id)) return; // dang cho dong bo / cho gui / da gui
   g_barsReqLine = line;
   g_barsReqId = id;
   g_barsReqAt = GetTickCount64();
   BarsTry(false);
  }

// Dung cau tra loi cho yeu cau dang cho. force = het gio cho dong bo.
void BarsTry(bool force)
  {
   if(g_barsReqId == 0) return;
   string f[];
   if(StringSplit(g_barsReqLine, '|', f) < 5) { g_barsReqId = 0; return; }
   int n = (int)StringToInteger(f[4]);
   if(n < 1) n = 1;
   if(n > 300) n = 300;
   bool synced = false;
   string ans = BuildBars(f[2], f[3], n, synced);
   if(!synced && !force && StringFind(ans, "err|") != 0) return; // cho terminal dong bo lich su
   g_barsAns = IntegerToString(g_barsReqId) + "|" + ans;
   g_barsAnsId = g_barsReqId;
   g_barsAnsAt = GetTickCount64();
   g_barsReqId = 0;
   g_barsReqLine = "";
  }

// Moi giay (OnTimer): thu lai yeu cau dang cho dong bo; giu am lich su cac symbol da hoi.
void BarsRetry()
  {
   if(g_barsReqId != 0) BarsTry(GetTickCount64() - g_barsReqAt >= 4000);
   BarsWarmTick();
  }

// "bars=...\n" cho goi tin sap gui ("" = khong co / da qua 30 giay thi bo).
string BarsKv()
  {
   if(g_barsAnsId == 0) return "";
   if(GetTickCount64() - g_barsAnsAt > 30000) { g_barsAns = ""; g_barsAnsId = 0; return ""; }
   return "bars=" + g_barsAns + "\n";
  }

// Gateway tra 200 cho goi tin co bars= (Gateway chi tra 200 khi Server da nhan): bo cau tra loi, nho id.
void BarsDelivered(long sentId)
  {
   if(sentId == 0) return;
   if(g_barsSentN < 8) g_barsSent[g_barsSentN++] = sentId;
   else
     {
      for(int i = 1; i < 8; i++) g_barsSent[i - 1] = g_barsSent[i];
      g_barsSent[7] = sentId;
     }
   if(g_barsAnsId == sentId) { g_barsAns = ""; g_barsAnsId = 0; }
  }

//+------------------------------------------------------------------+
bool Seen(ulong id)
  {
   for(int i = 0; i < g_seenN; i++) if(g_seen[i] == id) return true;
   return false;
  }
void Remember(ulong id)
  {
   if(g_seenN < 64) { g_seen[g_seenN++] = id; return; }
   for(int i = 1; i < 64; i++) g_seen[i - 1] = g_seen[i];
   g_seen[63] = id;
  }
void AddAck(ulong id, string result)
  {
   if(g_acks != "") g_acks += ",";
   g_acks += (string)id + ":" + result;
  }

//+------------------------------------------------------------------+
//| Id tin hieu da xu ly: ghi vao Global Variable TRUOC khi goi san, |
//| nen EA khoi dong lai / Gateway giao lai deu khong mo lenh lan 2. |
//+------------------------------------------------------------------+
string GvName(ulong id) { return "OCEAN_" + (string)AccountInfoInteger(ACCOUNT_LOGIN) + "_" + (string)id; }
bool Done(ulong id) { return GlobalVariableCheck(GvName(id)); }
void MarkDone(ulong id) { GlobalVariableSet(GvName(id), (double)TimeCurrent()); }

//+------------------------------------------------------------------+
//| Dong tin hieu:                                                   |
//|  S|id|side|symbol|tf|entry|sl|tp1|tp2|tp3|ageSec                 |
//|  U|id|side|status|symbol|tf|entry|sl|tp|ageSec                   |
//| Ket qua ack: opened:N | pending:N | opened:D+pending:P |         |
//|  trading_off | too_old | price_dev | bad_levels | bad_stops |      |
//|  no_symbol | max_lots | failed:<ma> | retry:D/N | partial:D/N_<ly do>|
//|  time_block | news_block (loc gio / loc tin: ngung vao lenh)         |
//+------------------------------------------------------------------+
void HandleResponse(string text)
  {
   string lines[];
   int nl = StringSplit(text, '\n', lines);
   g_remoteOff = false;
   for(int i = 1; i < nl; i++) // dong 0 la "OK"
     {
      // Dong "R|0" = tai khoan bi TAT tu xa (Server da chan tin hieu; EA chi hien trang thai). Khong co dong nay = dang BAT.
      if(StringFind(lines[i], "R|0") == 0) { g_remoteOff = true; continue; }
      // Dong "P|rev=N;khoa=gia tri;..." = bo input ghi de tu xa (Gateway da kiem). Chi co 2 truong nen EA cu bo qua.
      if(StringFind(lines[i], "P|") == 0) { ApplyRemoteParams(StringSubstr(lines[i], 2)); continue; }
      // Dong "C|id|SYMBOL|TF|N" (v0.10.0) = Server can nen cho anh chart. Doc TRUOC bo doc tin hieu ben duoi (khong ack, khong nho id).
      if(StringFind(lines[i], "C|") == 0) { OnBarsRequest(lines[i]); continue; }
      string f[];
      int nf = StringSplit(lines[i], '|', f);
      if(nf < 3) continue;
      ulong id = (ulong)StringToInteger(f[1]);
      if(id == 0) continue;
      if(Seen(id) || Done(id))
        {
         // Server giao LAI tin hieu con do (ack cu: retry/partial/loi tam thoi) de EA bu lenh. Chi lam khi: bat bu lenh, tin hieu da duoc EA nay
         // danh dau, khong con dang thu lai trong bo nho, va chua ket thuc han (ket qua cuoi khong con thieu).
         string r0 = "received";
         if(f[0] == "S" && nf >= 11 && MakeupOn() && Done(id) && !JobActive(id) && !IsFinal(id))
            r0 = MakeupRedeliver(id, f[2], f[3], StringToDouble(f[5]), StringToDouble(f[6]),
                                 StringToDouble(f[7]), StringToDouble(f[8]), StringToDouble(f[9]), (int)StringToInteger(f[10]));
         AddAck(id, r0);
         continue;
        }
      Remember(id);
      string res = "received";
      if(f[0] == "S" && nf >= 11)
         res = OnEntrySignal(id, f[2], f[3], f[4], StringToDouble(f[5]), StringToDouble(f[6]),
                             StringToDouble(f[7]), StringToDouble(f[8]), StringToDouble(f[9]), (int)StringToInteger(f[10]));
      else if(f[0] == "U" && nf >= 10)
         OnUpdateSignal(id, f[2], f[3], f[4], f[5], StringToDouble(f[6]), StringToDouble(f[7]), StringToDouble(f[8]));
      AddAck(id, res);
     }
  }

double TotalOpenLots()
  {
   double t = 0;
   for(int i = 0; i < PositionsTotal(); i++)
     {
      ulong tk = PositionGetTicket(i);
      if(tk == 0 || !PositionSelectByTicket(tk)) continue;
      if(PositionGetInteger(POSITION_MAGIC) == InpMagic) t += PositionGetDouble(POSITION_VOLUME);
     }
   return t;
  }

// Tong lot cac LENH CHO (Limit/Stop) cua EA (magic nay): tinh vao han muc InpMaxTotalLots vi chung se thanh vi the khi khop.
double TotalPendingLots()
  {
   double t = 0;
   for(int i = 0; i < OrdersTotal(); i++)
     {
      ulong tk = OrderGetTicket(i);
      if(tk == 0) continue;
      if(OrderGetInteger(ORDER_MAGIC) != InpMagic) continue;
      if(!IsPendingType((ENUM_ORDER_TYPE)OrderGetInteger(ORDER_TYPE))) continue;
      t += OrderGetDouble(ORDER_VOLUME_CURRENT);
     }
   return t;
  }
double TotalExposureLots() { return TotalOpenLots() + TotalPendingLots(); }

bool IsPendingType(ENUM_ORDER_TYPE ty)
  {
   return ty == ORDER_TYPE_BUY_LIMIT || ty == ORDER_TYPE_BUY_STOP || ty == ORDER_TYPE_SELL_LIMIT || ty == ORDER_TYPE_SELL_STOP;
  }

double NormVol(string sym, double v)
  {
   double mn = SymbolInfoDouble(sym, SYMBOL_VOLUME_MIN), mx = SymbolInfoDouble(sym, SYMBOL_VOLUME_MAX), st = SymbolInfoDouble(sym, SYMBOL_VOLUME_STEP);
   if(st <= 0) st = 0.01;
   v = MathFloor(v / st + 1e-9) * st;
   return NormalizeDouble(MathMax(mn, MathMin(mx, v)), 2);
  }

//+------------------------------------------------------------------+
//| Tim ten symbol dung o san cho ten tu tin hieu.                   |
//| 1) Ten khop CHINH XAC thi dung luon (Gateway da map neu co).     |
//| 2) Khong co: tim symbol bat dau bang ten do va chi them toi da 4 |
//|    ky tu (hau to cua san: m, .a, _i, pro...). Chon ten NGAN NHAT;|
//|    neu co hai ten cung do dai thi coi la mo ho va KHONG danh.    |
//| Tra ve "" neu khong co hoac mo ho. Ket qua duoc nho lai.         |
//+------------------------------------------------------------------+
string g_symKey[16];
string g_symVal[16];
int    g_symN = 0;

string ResolveSymbol(string want)
  {
   for(int i = 0; i < g_symN; i++) if(g_symKey[i] == want) return g_symVal[i];
   string found = "";
   if(SymbolSelect(want, true)) found = want;
   else if(InpAutoSymbol)
     {
      string up = want; StringToUpper(up);
      int wl = StringLen(up), total = SymbolsTotal(false), bestLen = 1000, ties = 0;
      for(int i = 0; i < total; i++)
        {
         string nm = SymbolName(i, false), u = nm; StringToUpper(u);
         int l = StringLen(u);
         if(l <= wl || l > wl + 4 || StringFind(u, up) != 0) continue;
         if(l < bestLen) { bestLen = l; found = nm; ties = 1; }
         else if(l == bestLen) ties++;
        }
      if(ties > 1) { Print("OceanRelay: ten symbol ", want, " mo ho o san nay (nhieu ten gan giong) -> khong danh, dat OCEAN_SYMBOL_MAP o Gateway"); found = ""; }
      else if(found != "" && !SymbolSelect(found, true)) found = "";
      if(found != "") Print("OceanRelay: tu dong ghep ", want, " -> ", found);
     }
   if(g_symN < 16) { g_symKey[g_symN] = want; g_symVal[g_symN] = found; g_symN++; }
   return found;
  }

//+------------------------------------------------------------------+
//| So thu tu lenh THEO NGAY (comment: <InpComment>#<so>/TPn).       |
//| Moi ngay (gio server) bat dau lai tu 1, khong dem vo han theo id |
//| tin hieu cua Server. Bo dem luu o Global Variable                |
//| OCEANSEQ_<login> = yyyymmdd*10000 + so, nen khoi dong lai EA van |
//| dem tiep dung. Id tin hieu that van dung de chong mo lenh lap.   |
//+------------------------------------------------------------------+
int DayOf(datetime t)
  {
   MqlDateTime m;
   TimeToStruct(t, m);
   return m.year * 10000 + m.mon * 100 + m.day;
  }

string SeqGv() { return "OCEANSEQ_" + (string)AccountInfoInteger(ACCOUNT_LOGIN); }

int NextSeq(int &day)
  {
   day = DayOf(TimeCurrent());
   double v = GlobalVariableCheck(SeqGv()) ? GlobalVariableGet(SeqGv()) : 0.0;
   int vd = (int)MathFloor(v / 10000.0);
   int n = (vd == day) ? (int)MathRound(v - (double)vd * 10000.0) : 0;
   n = (n >= 9999) ? 1 : n + 1;
   GlobalVariableSet(SeqGv(), (double)day * 10000.0 + (double)n);
   return n;
  }

//+------------------------------------------------------------------+
//| KHOP DUNG GIA SIGNAL + THU LAI KHI MAT KET NOI                   |
//|                                                                  |
//| Cac bien phap de lenh khop tai vi tri Signal (sai so cho phep la |
//| InpMaxDevPips, vi du 10 pip = 1.0 gia vang; lech hon thi KHONG   |
//| danh):                                                           |
//|  1) Moi lan thu (ke ca thu lai) doc GIA MOI roi moi kiem: mua    |
//|     so voi Ask, ban so voi Bid. Lech > sai so thi bo.            |
//|  2) Kiem rieng TUNG chan lenh: gia da di qua TP cua chan do thi  |
//|     bo chan do, khong gui lenh sai phia.                         |
//|  3) Truot gia gui kem lenh = phan sai so con lai (theo huong bat |
//|     loi), toi da InpSlippagePts, de san tu choi neu gia chay qua.|
//|  4) Sau khi khop doc lai GIA KHOP: lech Entry qua sai so (san bo |
//|     qua truot gia) thi canh bao, ngung mo not cac chan con lai,  |
//|     va dong lenh do neu InpCloseBadFill = true.                  |
//|  5) Truoc moi lan thu lai kiem lenh cua chan do da vao san chua  |
//|     (timeout nhung lenh da khop) de khong mo lap.                |
//|                                                                  |
//| Loi tam thoi (mat ket noi retcode 6 / 10031, requote, timeout,   |
//| off quotes...): chan chua mo duoc thu lai moi InpRetrySec giay,  |
//| toi da InpRetryMaxSec giay, cho den khi du 3 lenh TP1/TP2/TP3,   |
//| gia di qua sai so, hoac het han. Ack: retry:D/N khi dang thu lai,|
//| ket thuc: opened:N | partial:D/N_<ly do> | <ma loi>.             |
//+------------------------------------------------------------------+
double PipSize(string sym)
  {
   double pt = SymbolInfoDouble(sym, SYMBOL_POINT);
   int pp = InpPipPoints;
   if(pp <= 0)
     {
      pp = 10;
      if((int)SymbolInfoInteger(sym, SYMBOL_DIGITS) == 3 && SymbolInfoDouble(sym, SYMBOL_BID) >= 1000.0) pp = 100; // vang 3 so le: 1 pip = 0.1 gia
     }
   return pt * pp;
  }

double TolPrice(string sym) { return rv_InpMaxDevPips > 0 ? rv_InpMaxDevPips * PipSize(sym) : 0.0; }

// Loi tam thoi: dang thu lai duoc. 6/8/128/135-138/146 la ma kieu MT4 ma mot so san MT5 van tra ve (6 = no connection with trade server).
bool IsTransientRc(uint rc)
  {
   if(rc == 0 || rc == 6 || rc == 8 || rc == 128 || rc == 135 || rc == 136 || rc == 137 || rc == 138 || rc == 146) return true;
   return rc == TRADE_RETCODE_REQUOTE || rc == TRADE_RETCODE_REJECT || rc == TRADE_RETCODE_TIMEOUT || rc == TRADE_RETCODE_PRICE_CHANGED ||
          rc == TRADE_RETCODE_PRICE_OFF || rc == TRADE_RETCODE_CONNECTION || rc == TRADE_RETCODE_TOO_MANY_REQUESTS ||
          rc == TRADE_RETCODE_ERROR || rc == TRADE_RETCODE_LOCKED;
  }

double LegTp(const RetryJob &j, int k)
  {
   if(rv_InpTP3Only) return j.tp3;
   return (k == 0) ? j.tp1 : ((k == 1) ? j.tp2 : j.tp3);
  }
int LegNo(int k) { return rv_InpTP3Only ? 3 : k + 1; }
int AllMask(const RetryJob &j) { return (1 << j.n) - 1; }
int Acct(const RetryJob &j) { return j.doneMask | j.pendMask; } // chan da "co lenh" (da mo hoac da dat bu)
int CountBits(int m)
  {
   int c = 0;
   for(int i = 0; i < 3; i++) if(((m >> i) & 1) != 0) c++;
   return c;
  }
string LegComment(const RetryJob &j, int k) { return StringFormat("%s#%d/TP%d", InpComment, j.seq, LegNo(k)); }

// Trang thai chan k cua job: 0 = chua co lenh nao; 1 = da vao san (vi the dang mo, hoac vua mo/dong trong 1 gio qua);
// 2 = dang co lenh CHO (Limit/Stop bu) chua khop. Dung de khong mo lap (timeout nhung lenh van khop, EA khoi dong lai, Server giao lai).
int LegState(const RetryJob &j, int k)
  {
   if(j.seq <= 0) return 0;
   string want = LegComment(j, k);
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong tk = PositionGetTicket(i);
      if(tk == 0 || !PositionSelectByTicket(tk)) continue;
      if(PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
      if(PositionGetString(POSITION_COMMENT) != want) continue;
      if(DayOf((datetime)PositionGetInteger(POSITION_TIME)) == j.seqDay) return 1;
     }
   for(int i = OrdersTotal() - 1; i >= 0; i--)
     {
      ulong tk = OrderGetTicket(i);
      if(tk == 0) continue;
      if(OrderGetInteger(ORDER_MAGIC) != InpMagic) continue;
      if(OrderGetString(ORDER_COMMENT) != want) continue;
      if(DayOf((datetime)OrderGetInteger(ORDER_TIME_SETUP)) == j.seqDay) return 2;
     }
   if(HistorySelect(TimeCurrent() - 3600, TimeCurrent() + 60))
     {
      for(int i = HistoryDealsTotal() - 1; i >= 0; i--)
        {
         ulong d = HistoryDealGetTicket(i);
         if(d == 0) continue;
         if(HistoryDealGetInteger(d, DEAL_MAGIC) != InpMagic) continue;
         if(HistoryDealGetInteger(d, DEAL_ENTRY) != DEAL_ENTRY_IN) continue;
         if(HistoryDealGetString(d, DEAL_COMMENT) != want) continue;
         if(DayOf((datetime)HistoryDealGetInteger(d, DEAL_TIME)) == j.seqDay) return 1;
        }
     }
   return 0;
  }

void CloseLeg(const RetryJob &j, int k)
  {
   string want = LegComment(j, k);
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong tk = PositionGetTicket(i);
      if(tk == 0 || !PositionSelectByTicket(tk)) continue;
      if(PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
      if(PositionGetString(POSITION_COMMENT) != want) continue;
      if(g_trade.PositionClose(tk)) Print("OceanRelay: da dong lenh ", want, " ticket ", tk, " vi khop lech Entry qua sai so");
      else Print("OceanRelay: KHONG dong duoc lenh ", want, " ticket ", tk, " retcode=", g_trade.ResultRetcode(), " ", g_trade.ResultRetcodeDescription());
      return;
     }
  }

// Chuoi ack cua job: du lenh = opened:N | pending:P | opened:D+pending:P (P chan da dat bu lenh cho); dang cho thu lai = retry:D/N;
// ket thuc con thieu = partial:(D+P)/N_<ly do>; khong co chan nao = <ly do>.
string JobResult(const RetryJob &j, bool pending)
  {
   int d = CountBits(j.doneMask), p = CountBits(j.pendMask);
   if(pending) return "retry:" + IntegerToString(d) + "/" + IntegerToString(j.n);
   if(d + p == j.n)
     {
      if(p == 0) return "opened:" + IntegerToString(d);
      if(d == 0) return "pending:" + IntegerToString(p);
      return "opened:" + IntegerToString(d) + "+pending:" + IntegerToString(p);
     }
   string w = j.why;
   if(w == "") w = "retry_timeout";
   if(d + p == 0) return w;
   StringReplace(w, ":", "_");
   StringReplace(w, ",", "_");
   return "partial:" + IntegerToString(d + p) + "/" + IntegerToString(j.n) + "_" + w;
  }

// Mot luot vao lenh cho cac chan chua mo cua job. true = xong (du lenh hoac het cach); false = can thu lai sau.
bool RunJob(RetryJob &j)
  {
   int all = AllMask(j);
   if(GetTickCount64() > j.deadlineMs && j.tries > 0)
     {
      if(j.why == "") j.why = "retry_timeout";
      // Het thoi gian thu lai ma van thieu chan: bat bu lenh thi dat lenh cho (Limit/Stop) cho cac chan con thieu.
      if(MakeupOn()) { EnsureMarked(j); MakeupLegs(j); }
      j.dropMask = all & ~Acct(j);
      Print("OceanRelay: #", j.id, " het han thu lai (", rv_InpRetryMaxSec, "s), da mo ", CountBits(j.doneMask), "/", j.n);
      return true;
     }
   j.tries++;
   string sym = j.symbol;
   {
       string bc = EntryBlocked(); // vao khung ngung/gan tin giua luc dang thu lai: bo cac chan chua mo
       if (bc != "") {
           j.why = bc;
           j.dropMask = all & ~Acct(j);
           Print("OceanRelay: bo #", j.id, " - ", g_blockWhy);
           return true;
       }
   }
   if(!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED))
     { j.why = "trading_off"; j.dropMask = all & ~Acct(j); Print("OceanRelay: Algo Trading tat"); return true; }
   if(!TerminalInfoInteger(TERMINAL_CONNECTED))
     { j.why = "no_connection"; if(j.tries == 1) Print("OceanRelay: #", j.id, " mat ket noi may chu giao dich, se thu lai"); return false; }

   bool   buy = j.buy;
   double ask = SymbolInfoDouble(sym, SYMBOL_ASK), bid = SymbolInfoDouble(sym, SYMBOL_BID), pt = SymbolInfoDouble(sym, SYMBOL_POINT);
   int    dg  = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
   if(ask <= 0 || bid <= 0 || pt <= 0) { j.why = "no_quote"; return false; }
   double px  = buy ? ask : bid;
   double tol = TolPrice(sym);

   // (1) Gia MOI phai con trong sai so so voi Entry cua Signal.
   if(tol > 0 && MathAbs(px - j.entry) > tol + pt / 2)
     {
      j.why = "price_dev";
      // Gia da di xa Entry qua sai so (khong duoi theo gia): bat bu lenh thi dat Limit/Stop tai Entry cho cac chan chua mo.
      if(MakeupOn()) { EnsureMarked(j); MakeupLegs(j); }
      j.dropMask = all & ~Acct(j);
      Print("OceanRelay: bo #", j.id, " gia ", DoubleToString(px, dg), " lech Entry ", DoubleToString(j.entry, dg), " ",
            DoubleToString(MathAbs(px - j.entry) / PipSize(sym), 1), " pip > ", DoubleToString(rv_InpMaxDevPips, 1), " pip (da mo ", CountBits(j.doneMask), "/", j.n, ")");
      return true;
     }
   // SL phai dung phia va du xa so voi GIA HIEN TAI (Server da kiem phia theo Entry, day la kiem lan 2 theo gia that)
   double minDist = (double)SymbolInfoInteger(sym, SYMBOL_TRADE_STOPS_LEVEL) * pt;
   if(!(buy ? (j.sl < px) : (j.sl > px)))
     { j.why = "bad_levels"; j.dropMask = all & ~Acct(j); Print("OceanRelay: bo #", j.id, " SL sai phia so voi gia hien tai"); return true; }
   if(MathAbs(px - j.sl) < minDist)
     { j.why = "bad_stops"; j.dropMask = all & ~Acct(j); Print("OceanRelay: bo #", j.id, " SL gan hon stops level"); return true; }

   // Ghi nho id TRUOC khi goi san: loi giua chung thi khong bao gio mo lap (EA khoi dong lai / Gateway giao lai).
   EnsureMarked(j);
   g_trade.SetTypeFillingBySymbol(sym);

   bool retry = false;
   for(int k = 0; k < j.n && !retry; k++)
     {
      int bit = 1 << k;
      if(((Acct(j) | j.dropMask) & bit) != 0) continue;
      double tp = LegTp(j, k);
      // (2) Kiem rieng tung chan: gia da di qua TP cua chan nay thi bo chan nay.
      if(!(buy ? (tp > px) : (tp < px))) { j.dropMask |= bit; j.why = "bad_levels"; Print("OceanRelay: bo chan TP", LegNo(k), " cua #", j.id, ": gia da di qua TP"); continue; }
      if(MathAbs(tp - px) < minDist)     { j.dropMask |= bit; j.why = "bad_stops";  Print("OceanRelay: bo chan TP", LegNo(k), " cua #", j.id, ": TP gan hon stops level"); continue; }
      // (5) Lenh cua chan nay da vao san roi (lan gui truoc timeout) thi coi nhu da mo.
      int st = LegState(j, k);
      if(st != 0)
        {
         if(st == 1) j.doneMask |= bit; else j.pendMask |= bit;
         Print("OceanRelay: chan TP", LegNo(k), " cua #", j.id, st == 1 ? " da co lenh o san" : " da co lenh cho o san");
         continue;
        }
      if(TotalExposureLots() + j.lot > rv_InpMaxTotalLots + 1e-9)
        { j.dropMask |= all & ~Acct(j); j.why = "max_lots"; Print("OceanRelay: bo #", j.id, " vuot InpMaxTotalLots"); break; }

      // (3) Truot gia = phan sai so con lai theo huong bat loi (mua: khop khong cao hon Entry+sai so; ban: khong thap hon Entry-sai so).
      int dev = rv_InpSlippagePts;
      if(tol > 0)
        {
         double room = buy ? (j.entry + tol - px) : (px - (j.entry - tol));
         dev = MathMin(dev, (int)MathFloor(MathMax(0.0, room) / pt + 1e-9));
        }
      g_trade.SetDeviationInPoints(dev);

      string cm = LegComment(j, k);
      bool sent = buy ? g_trade.Buy(j.lot, sym, 0, NormalizeDouble(j.sl, dg), NormalizeDouble(tp, dg), cm)
                      : g_trade.Sell(j.lot, sym, 0, NormalizeDouble(j.sl, dg), NormalizeDouble(tp, dg), cm);
      uint rc = g_trade.ResultRetcode();
      if(sent && (rc == TRADE_RETCODE_DONE || rc == TRADE_RETCODE_PLACED))
        {
         j.doneMask |= bit;
         j.lastRc = 0;
         // (4) Doc lai GIA KHOP: lech Entry qua sai so thi ngung mo not (va dong lenh neu InpCloseBadFill).
         double fp = g_trade.ResultPrice();
         if(tol > 0 && fp > 0 && MathAbs(fp - j.entry) > tol + pt / 2)
           {
            Print("OceanRelay: CANH BAO #", j.id, " chan TP", LegNo(k), " khop ", DoubleToString(fp, dg), " lech Entry ", DoubleToString(j.entry, dg), " ",
                  DoubleToString(MathAbs(fp - j.entry) / PipSize(sym), 1), " pip > ", DoubleToString(rv_InpMaxDevPips, 1), " pip -> ngung mo not cac chan con lai");
            if(rv_InpCloseBadFill) CloseLeg(j, k);
            j.dropMask |= all & ~Acct(j);
            j.why = "fill_dev";
            break;
           }
        }
      else
        {
         j.lastRc = rc;
         j.why = "failed:" + IntegerToString((int)rc);
         Print("OceanRelay: lenh TP", LegNo(k), " cua #", j.id, " that bai retcode=", rc, " ", g_trade.ResultRetcodeDescription(),
               IsTransientRc(rc) ? " -> se thu lai" : "");
         if(IsTransientRc(rc)) { retry = true; break; }
         if(rc == TRADE_RETCODE_INVALID_STOPS) { j.dropMask |= bit; continue; } // chi chan nay sai muc, chan khac van thu
         j.dropMask |= all & ~Acct(j); // loi khong the khac phuc (het tien, thi truong dong...): ngung
         break;
        }
     }
   if(retry) return false;
   return ((Acct(j) | j.dropMask) & all) == all;
  }

// Moi giay: thu lai cac tin hieu con chan chua mo. Xong thi ack ket qua cuoi (ghi de ack "retry:" truoc do o Server).
void ProcessRetries()
  {
   if(g_jobN == 0) return;
   for(int i = g_jobN - 1; i >= 0; i--)
     {
      if(GetTickCount64() < g_jobs[i].nextMs) continue;
      if(!RunJob(g_jobs[i]))
        {
         g_jobs[i].nextMs = GetTickCount64() + (ulong)MathMax(1, rv_InpRetrySec) * 1000;
         continue;
        }
      string res = JobResult(g_jobs[i], false);
      MarkFinal(g_jobs[i].id, res);
      Print("OceanRelay: #", g_jobs[i].id, " ket thuc: ", res, " (lenh so ", g_jobs[i].seq, ", ", g_jobs[i].tries, " luot)");
      AddAck(g_jobs[i].id, res);
      g_jobs[i] = g_jobs[g_jobN - 1];
      g_jobN--;
     }
  }

//+------------------------------------------------------------------+
//| BU LENH (MAKEUP)                                                 |
//| Chan TP1/2/3 con thieu (loi san/terminal, het thoi gian thu lai, |
//| gia di xa Entry, tin hieu den tre) thi DAT LENH CHO tai Entry:   |
//|   MUA : Entry < Ask -> Buy Limit ; Entry > Ask -> Buy Stop       |
//|   BAN : Entry > Bid -> Sell Limit; Entry < Bid -> Sell Stop      |
//| (gia dang trong sai so InpMaxDevPips cua Entry thi vao thi truong|
//| nhu thuong). Lenh cho cung SL/TP/comment cua chan do, tu huy sau |
//| N giay ke tu luc tin hieu phat ra. Moi chan duoc kiem tra truoc  |
//| (vi the, lenh cho, lich su 1 gio) nen khong bao gio mo lap.      |
//| Server giao LAI tin hieu con do (kiem tra ack) de EA bu tiep sau |
//| khi khoi dong lai; tin hieu do EA doi cu xu ly (khong co so thu  |
//| tu luu) thi bo qua de khong mo lap khi nang cap.                 |
//+------------------------------------------------------------------+
bool MakeupOn() { return InpAllowTrading && rv_InpMakeupEnable; }
int  MakeupSec() { return MathMax(30, MathMin(1800, rv_InpMakeupExpirySec)); }
string MakeupLabel()
  {
   if(!rv_InpMakeupEnable) return "TAT";
   return (InpAllowTrading ? "BAT" : "BAT (nhung DANH LENH dang TAT)") + " (Limit/Stop, het han " + IntegerToString(MakeupSec()) + "s)";
  }

string LoginStr() { return (string)AccountInfoInteger(ACCOUNT_LOGIN); }
string IdGv(ulong id)  { return "OCEANID_"  + LoginStr() + "_" + (string)id; }     // = yyyymmdd*10000 + so thu tu lenh cua tin hieu
string FinGv(ulong id) { return "OCEANFIN_" + LoginStr() + "_" + (string)id; }     // tin hieu da xong han (khong con thieu)
string PxGv(ulong ticket) { return "OCEANPX_" + LoginStr() + "_" + (string)ticket; } // gio server het han cua lenh cho
bool IsFinal(ulong id) { return GlobalVariableCheck(FinGv(id)); }

bool JobActive(ulong id)
  {
   for(int i = 0; i < g_jobN; i++) if(g_jobs[i].id == id) return true;
   return false;
  }

// Danh dau tin hieu (chong mo lap) va cap so thu tu lenh; luu so thu tu theo id de Server giao lai thi nhan ra cac chan da co.
void EnsureMarked(RetryJob &j)
  {
   if(j.marked) return;
   MarkDone(j.id);
   j.seq = NextSeq(j.seqDay);
   j.marked = true;
   GlobalVariableSet(IdGv(j.id), (double)j.seqDay * 10000.0 + (double)j.seq);
   Print("OceanRelay: tin hieu #", j.id, " -> lenh so ", j.seq, " cua ngay ", j.seqDay);
  }

bool LookupSeq(ulong id, int &seq, int &day)
  {
   if(!GlobalVariableCheck(IdGv(id))) return false;
   double v = GlobalVariableGet(IdGv(id));
   day = (int)MathFloor(v / 10000.0);
   seq = (int)MathRound(v - (double)day * 10000.0);
   return seq > 0;
  }

// Ket qua ack co nghia "con thieu chan vi loi tam thoi" (Server se giao lai)? Phai khop isIncompleteResult o src/shared/makeup.ts.
bool TransientReasonText(string r)
  {
   if(r == "no_connection" || r == "retry_timeout" || r == "no_quote") return true;
   if(StringFind(r, "failed:") == 0 || StringFind(r, "failed_") == 0)
     {
      int rc = (int)StringToInteger(StringSubstr(r, 7));
      return rc > 0 && IsTransientRc((uint)rc);
     }
   return false;
  }
bool EaIncomplete(string res)
  {
   if(StringFind(res, "retry:") == 0) return true;
   if(StringFind(res, "partial:") == 0)
     {
      int u = StringFind(res, "_");
      return u > 0 && TransientReasonText(StringSubstr(res, u + 1));
     }
   return TransientReasonText(res);
  }
// Ket qua cuoi khong con thieu vi loi tam thoi: ghi nho de Server (hoac Gateway) giao lai cung khong bu them.
void MarkFinal(ulong id, string res)
  {
   if(!EaIncomplete(res)) GlobalVariableSet(FinGv(id), (double)TimeCurrent());
  }

// Co lenh cho (Limit/Stop) cua nhom (seq, day) voi so TP <= upTo khong? (BreakEven chua toi luc khi con chan thap hon dang cho khop.)
bool HasPendingLeg(int seq, int day, int upTo)
  {
   for(int i = OrdersTotal() - 1; i >= 0; i--)
     {
      ulong tk = OrderGetTicket(i);
      if(tk == 0) continue;
      if(OrderGetInteger(ORDER_MAGIC) != InpMagic) continue;
      if(!IsPendingType((ENUM_ORDER_TYPE)OrderGetInteger(ORDER_TYPE))) continue;
      int ps = 0, tpn = 0;
      if(!ParseComment(OrderGetString(ORDER_COMMENT), ps, tpn)) continue;
      if(ps == seq && tpn <= upTo && DayOf((datetime)OrderGetInteger(ORDER_TIME_SETUP)) == day) return true;
     }
   return false;
  }

// Dat 1 lenh cho tai Entry cho chan k. true = da dat (ghi gio het han vao Global Variable). rc = retcode.
bool PlacePending(const RetryJob &j, int k, double px, uint &rc)
  {
   string sym = j.symbol;
   bool   buy = j.buy;
   int    dg  = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
   double en = NormalizeDouble(j.entry, dg), sl = NormalizeDouble(j.sl, dg), tp = NormalizeDouble(LegTp(j, k), dg);
   string cm = LegComment(j, k);
   datetime expAt = j.recv + (datetime)MakeupSec();
   bool spec = (((int)SymbolInfoInteger(sym, SYMBOL_EXPIRATION_MODE) & SYMBOL_EXPIRATION_SPECIFIED) != 0);
   g_trade.SetTypeFilling(ORDER_FILLING_RETURN);
   for(int pass = 0; pass < 2; pass++)
     {
      bool useExp = (pass == 0 && spec); // san khong ho tro han thi dung GTC va tu EA huy (CleanupPending)
      ENUM_ORDER_TYPE_TIME tt = useExp ? ORDER_TIME_SPECIFIED : ORDER_TIME_GTC;
      datetime ex = useExp ? expAt : 0;
      bool sent;
      if(buy) sent = (en < px) ? g_trade.BuyLimit(j.lot, en, sym, sl, tp, tt, ex, cm)  : g_trade.BuyStop(j.lot, en, sym, sl, tp, tt, ex, cm);
      else    sent = (en > px) ? g_trade.SellLimit(j.lot, en, sym, sl, tp, tt, ex, cm) : g_trade.SellStop(j.lot, en, sym, sl, tp, tt, ex, cm);
      rc = g_trade.ResultRetcode();
      if(sent && (rc == TRADE_RETCODE_DONE || rc == TRADE_RETCODE_PLACED))
        {
         GlobalVariableSet(PxGv(g_trade.ResultOrder()), (double)expAt);
         return true;
        }
      if(!(useExp && rc == TRADE_RETCODE_INVALID_EXPIRATION)) break;
     }
   return false;
  }

// Bu cac chan con thieu cua job. Cap nhat doneMask/pendMask/dropMask/why; chan thieu vi loi tam thoi duoc de nguyen (ack partial/loi tam thoi
// nen Server giao lai de bu tiep). Khong tu dong thu lai trong vong lap: moi lan goi la mot luot.
void MakeupLegs(RetryJob &j)
  {
   int all = AllMask(j);
   string sym = j.symbol;
   if(!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED))
     { j.why = "trading_off"; j.dropMask |= all & ~Acct(j); return; }
   {
       string bc = EntryBlocked(); // khong dat lenh bu trong khung ngung / gan tin
       if (bc != "") {
           j.why = bc;
           j.dropMask |= all & ~Acct(j);
           Print("OceanRelay: bu lenh #", j.id, " bi chan - ", g_blockWhy);
           return;
       }
   }
   if(!TerminalInfoInteger(TERMINAL_CONNECTED)) { j.why = "no_connection"; return; }
   bool   buy = j.buy;
   double ask = SymbolInfoDouble(sym, SYMBOL_ASK), bid = SymbolInfoDouble(sym, SYMBOL_BID), pt = SymbolInfoDouble(sym, SYMBOL_POINT);
   int    dg  = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
   if(ask <= 0 || bid <= 0 || pt <= 0) { j.why = "no_quote"; return; }
   double px = buy ? ask : bid;
   double tol = TolPrice(sym);
   double minDist = (double)SymbolInfoInteger(sym, SYMBOL_TRADE_STOPS_LEVEL) * pt;
   if((int)(j.recv + (datetime)MakeupSec() - TimeTradeServer()) < 5)
     { j.why = "makeup_expired"; j.dropMask |= all & ~Acct(j); Print("OceanRelay: bu lenh #", j.id, " het cua so ", MakeupSec(), "s"); return; }
   // Gia da cham/vuot SL cua tin hieu: tin hieu vo hieu, khong dat bu.
   if(buy ? (px <= j.sl) : (px >= j.sl))
     { j.why = "bad_levels"; j.dropMask |= all & ~Acct(j); Print("OceanRelay: bu lenh #", j.id, " gia da toi SL -> khong dat"); return; }

   for(int k = 0; k < j.n; k++)
     {
      int bit = 1 << k;
      if(((Acct(j) | j.dropMask) & bit) != 0) continue;
      int st = LegState(j, k);
      if(st == 1) { j.doneMask |= bit; continue; }
      if(st == 2) { j.pendMask |= bit; continue; }
      if(TotalExposureLots() + j.lot > rv_InpMaxTotalLots + 1e-9)
        { j.dropMask |= all & ~Acct(j); j.why = "max_lots"; Print("OceanRelay: bu lenh #", j.id, " vuot InpMaxTotalLots"); break; }
      double tp = LegTp(j, k);
      double dist = MathAbs(px - j.entry);
      bool nearMkt = dist <= MathMax(tol, minDist) + pt / 2; // dang sat Entry: vao thi truong nhu thuong
      bool sent;
      uint rc = 0;
      if(nearMkt)
        {
         if(!(buy ? (tp > px) : (tp < px))) { j.dropMask |= bit; j.why = "bad_levels"; continue; }
         if(MathAbs(tp - px) < minDist || MathAbs(px - j.sl) < minDist) { j.dropMask |= bit; j.why = "bad_stops"; continue; }
         g_trade.SetTypeFillingBySymbol(sym);
         g_trade.SetDeviationInPoints(rv_InpSlippagePts);
         string cm = LegComment(j, k);
         sent = buy ? g_trade.Buy(j.lot, sym, 0, NormalizeDouble(j.sl, dg), NormalizeDouble(tp, dg), cm)
                    : g_trade.Sell(j.lot, sym, 0, NormalizeDouble(j.sl, dg), NormalizeDouble(tp, dg), cm);
         rc = g_trade.ResultRetcode();
         if(sent && (rc == TRADE_RETCODE_DONE || rc == TRADE_RETCODE_PLACED)) { j.doneMask |= bit; continue; }
        }
      else
        {
         // Lenh cho: SL va TP cua chan phai cach Entry it nhat stops level.
         if(MathAbs(j.entry - j.sl) < minDist || MathAbs(tp - j.entry) < minDist) { j.dropMask |= bit; j.why = "bad_stops"; continue; }
         sent = PlacePending(j, k, px, rc);
         if(sent)
           {
            j.pendMask |= bit;
            Print("OceanRelay: BU LENH #", j.id, " chan TP", LegNo(k), " dat lenh cho tai ", DoubleToString(j.entry, dg), " (gia hien tai ", DoubleToString(px, dg), ", het han sau ",
                  (int)(j.recv + (datetime)MakeupSec() - TimeTradeServer()), "s)");
            continue;
           }
        }
      j.why = "failed:" + IntegerToString((int)rc);
      Print("OceanRelay: bu lenh #", j.id, " chan TP", LegNo(k), " that bai retcode=", rc, " ", g_trade.ResultRetcodeDescription(), IsTransientRc(rc) ? " -> se bu lai khi Server giao lai" : "");
      if(IsTransientRc(rc)) break;
      if(rc == TRADE_RETCODE_INVALID_STOPS || rc == TRADE_RETCODE_INVALID_PRICE) { j.dropMask |= bit; continue; }
      j.dropMask |= all & ~Acct(j); // loi khong the khac phuc (het tien, qua nhieu lenh cho...): ngung
      break;
     }
  }

  // Mo rong SL/TP so voi tin hieu goc theo don vi GIA (khong phai pip). Duong = XA hon (BUY: SL xuong/TP len, SELL: SL len/TP xuong); AM = GAN lai; 0 = giu nguyen.
  // Sau khi dieu chinh kiem lai thu tu: BUY SL < Entry < TP1 <= TP2 <= TP3 (SELL nguoc lai). Sai thu tu thi tra false va KHONG sua SL/TP.
  bool ApplySlTpExtend(const bool buy, const double entry, double& sl, double& tp1, double& tp2, double& tp3) {
      if (rv_InpSLExtend == 0 && rv_InpTP1Extend == 0 && rv_InpTP2Extend == 0 && rv_InpTP3Extend == 0)
          return true;
      double n0 = buy ? sl - rv_InpSLExtend : sl + rv_InpSLExtend;
      double n1 = buy ? tp1 + rv_InpTP1Extend : tp1 - rv_InpTP1Extend;
      double n2 = buy ? tp2 + rv_InpTP2Extend : tp2 - rv_InpTP2Extend;
      double n3 = buy ? tp3 + rv_InpTP3Extend : tp3 - rv_InpTP3Extend;
      bool ok = buy ? (n0 < entry && entry < n1 && n1 <= n2 && n2 <= n3) : (n0 > entry && entry > n1 && n1 >= n2 && n2 >= n3);
      if (!ok) {
          Print("OceanRelay: SL/TP sau khi dieu chinh sai thu tu so voi Entry ", DoubleToString(entry, 5), " (SL ", DoubleToString(n0, 5), " TP1 ", DoubleToString(n1, 5), " TP2 ", DoubleToString(n2, 5), " TP3 ", DoubleToString(n3, 5), ") -> bo tin hieu");
          return false;
      }
      Print("OceanRelay: dieu chinh SL/TP (gia): SL ", DoubleToString(sl, 5), "->", DoubleToString(n0, 5),
            " | TP1 ", DoubleToString(tp1, 5), "->", DoubleToString(n1, 5),
            " | TP2 ", DoubleToString(tp2, 5), "->", DoubleToString(n2, 5),
            " | TP3 ", DoubleToString(tp3, 5), "->", DoubleToString(n3, 5));
      sl = n0;
      tp1 = n1;
      tp2 = n2;
      tp3 = n3;
      return true;
  }

// Server giao lai tin hieu da duoc EA nay danh dau (con thieu chan): bu cac chan chua co vi the/lenh cho. Tra ket qua de ack.
string MakeupRedeliver(ulong id, string side, string symbol, double entry, double sl, double tp1, double tp2, double tp3, int ageSec)
  {
   int seq = 0, day = 0;
   if(!LookupSeq(id, seq, day)) return "received"; // khong biet chan nao da vao (EA doi cu xu ly): khong dam bu, tranh mo lap
   if(ageSec > MakeupSec()) return "received";
   string sym = ResolveSymbol(symbol);
   if(sym == "" || SymbolInfoDouble(sym, SYMBOL_POINT) <= 0) return "no_symbol";
   bool buy = (side == "buy");
   bool ok = buy ? (sl < entry && entry < tp1 && tp1 <= tp2 && tp2 <= tp3) : (sl > entry && entry > tp1 && tp1 >= tp2 && tp2 >= tp3);
   if(!ok) return "bad_levels";
   if (!ApplySlTpExtend(buy, entry, sl, tp1, tp2, tp3))
       return "bad_levels";
   RetryJob j;
   j.id = id; j.buy = buy; j.symbol = sym; j.entry = entry; j.sl = sl; j.tp1 = tp1; j.tp2 = tp2; j.tp3 = tp3;
   j.n = rv_InpTP3Only ? 1 : 3;
   string lw = "";
   j.lot = LegLot(sym, buy, entry, sl, j.n, lw); // QUAN LY VON: tinh lai theo von hien tai
   if(j.lot <= 0) return lw;
   j.seq = seq; j.seqDay = day; j.marked = true;
   j.doneMask = 0; j.dropMask = 0; j.pendMask = 0; j.tries = 0; j.lastRc = 0; j.why = "";
   j.deadlineMs = 0; j.nextMs = 0;
   j.recv = TimeTradeServer() - (datetime)ageSec;
   Print("OceanRelay: Server giao lai #", id, " (lenh so ", seq, ", ", ageSec, "s) -> kiem tra va bu chan con thieu");
   MakeupLegs(j);
   string res = JobResult(j, false);
   MarkFinal(id, res);
   Print("OceanRelay: bu lenh #", id, " ket qua: ", res);
   return res;
  }

// Moi giay: huy lenh cho cua EA da qua han (lop du phong, phong khi san khong ho tro han lenh).
void CleanupPending()
  {
   for(int i = OrdersTotal() - 1; i >= 0; i--)
     {
      ulong tk = OrderGetTicket(i);
      if(tk == 0) continue;
      if(OrderGetInteger(ORDER_MAGIC) != InpMagic) continue;
      if(!IsPendingType((ENUM_ORDER_TYPE)OrderGetInteger(ORDER_TYPE))) continue;
      string nm = PxGv(tk);
      if(!GlobalVariableCheck(nm)) continue;
      if(TimeTradeServer() < (datetime)GlobalVariableGet(nm)) continue;
      if(g_trade.OrderDelete(tk)) { Print("OceanRelay: da huy lenh cho bu ", tk, " (het han)"); GlobalVariableDel(nm); }
      else Print("OceanRelay: KHONG huy duoc lenh cho ", tk, " retcode=", g_trade.ResultRetcode(), " ", g_trade.ResultRetcodeDescription());
     }
  }

// Lenh cho gui len Server: ticket,symbol,type,vol,price,sl,tp,conLaiGiay;...  (type: buylimit|buystop|selllimit|sellstop)
string BuildOrders()
  {
   string s = "";
   int cnt = 0;
   for(int i = 0; i < OrdersTotal() && cnt < 50; i++)
     {
      ulong tk = OrderGetTicket(i);
      if(tk == 0) continue;
      if(OrderGetInteger(ORDER_MAGIC) != InpMagic) continue;
      ENUM_ORDER_TYPE ty = (ENUM_ORDER_TYPE)OrderGetInteger(ORDER_TYPE);
      string t = "";
      if(ty == ORDER_TYPE_BUY_LIMIT) t = "buylimit";
      else if(ty == ORDER_TYPE_BUY_STOP) t = "buystop";
      else if(ty == ORDER_TYPE_SELL_LIMIT) t = "selllimit";
      else if(ty == ORDER_TYPE_SELL_STOP) t = "sellstop";
      else continue;
      string sym0 = OrderGetString(ORDER_SYMBOL);
      int dg = (int)SymbolInfoInteger(sym0, SYMBOL_DIGITS);
      string sym = sym0;
      StringReplace(sym, ",", "_"); StringReplace(sym, ";", "_");
      string left = "";
      string nm = PxGv(tk);
      if(GlobalVariableCheck(nm)) left = IntegerToString(MathMax(0, (int)((datetime)GlobalVariableGet(nm) - TimeTradeServer())));
      s += StringFormat("%I64u,%s,%s,%.2f,%s,%s,%s,%s;", tk, sym, t, OrderGetDouble(ORDER_VOLUME_CURRENT),
                        DoubleToString(OrderGetDouble(ORDER_PRICE_OPEN), dg),
                        DoubleToString(OrderGetDouble(ORDER_SL), dg),
                        DoubleToString(OrderGetDouble(ORDER_TP), dg), left);
      cnt++;
     }
   return s;
  }

// Setup (input) gui len Server de hien tren giao dien va de Server biet EA co bat bu lenh khong. Khong gui dia chi Gateway/Terminal ID.
string CfgKv(string k, string v)
  {
   StringReplace(v, ";", " "); StringReplace(v, "=", " "); StringReplace(v, "\n", " "); StringReplace(v, "\r", " ");
   return k + "=" + v + ";";
  }
string B01(bool v) { return v ? "1" : "0"; }
string BuildCfg()
  {
   string s = "";
   s += CfgKv("InpAllowTrading", B01(InpAllowTrading));
   s += CfgKv("InpLotPerOrder", DoubleToString(rv_InpLotPerOrder, 2));
   s += CfgKv("InpMaxTotalLots", DoubleToString(rv_InpMaxTotalLots, 2));
   s += CfgKv("InpMaxAgeSec", IntegerToString(rv_InpMaxAgeSec));
   s += CfgKv("InpMaxDevPips", DoubleToString(rv_InpMaxDevPips, 1));
   s += CfgKv("InpSlippagePts", IntegerToString(rv_InpSlippagePts));
   s += CfgKv("InpCloseBadFill", B01(rv_InpCloseBadFill));
   s += CfgKv("InpRetrySec", IntegerToString(rv_InpRetrySec));
   s += CfgKv("InpRetryMaxSec", IntegerToString(rv_InpRetryMaxSec));
   s += CfgKv("InpTP3Only", B01(rv_InpTP3Only));
   s += CfgKv("InpSLExtend", DoubleToString(rv_InpSLExtend, 2));
   s += CfgKv("InpTP1Extend", DoubleToString(rv_InpTP1Extend, 2));
   s += CfgKv("InpTP2Extend", DoubleToString(rv_InpTP2Extend, 2));
   s += CfgKv("InpTP3Extend", DoubleToString(rv_InpTP3Extend, 2));
   s += CfgKv("InpMagic", (string)InpMagic);
   s += CfgKv("InpComment", InpComment);
   s += CfgKv("InpMakeupEnable", B01(rv_InpMakeupEnable));
   s += CfgKv("InpMakeupExpirySec", IntegerToString(MakeupSec()));
   s += CfgKv("InpBEEnable", B01(rv_InpBEEnable));
   s += CfgKv("InpBETrigger", IntegerToString((int)rv_InpBETrigger));
   s += CfgKv("InpBEOffset", DoubleToString(rv_InpBEOffset, 2));
   s += CfgKv("InpBEUnit", IntegerToString((int)rv_InpBEUnit));
   s += CfgKv("InpBELockProfit", B01(rv_InpBELockProfit));
   s += CfgKv("InpUsePauseFilter", B01(rv_InpUsePauseFilter));
   s += CfgKv("InpUseNewsFilter", B01(rv_InpUseNewsFilter));
   s += CfgKv("InpNewsBeforeMin", IntegerToString(rv_InpNewsBeforeMin));
   s += CfgKv("InpNewsAfterMin", IntegerToString(rv_InpNewsAfterMin));
   s += CfgKv("InpFilterTimeSource", IntegerToString((int)rv_InpFilterTimeSource));
   s += CfgKv("InpPause1On", B01(rv_InpPause1On));
   s += CfgKv("InpPause1StartH", IntegerToString((int)rv_InpPause1StartH));
   s += CfgKv("InpPause1StartM", IntegerToString((int)rv_InpPause1StartM));
   s += CfgKv("InpPause1EndH", IntegerToString((int)rv_InpPause1EndH));
   s += CfgKv("InpPause1EndM", IntegerToString((int)rv_InpPause1EndM));
   s += CfgKv("InpPause2On", B01(rv_InpPause2On));
   s += CfgKv("InpPause2StartH", IntegerToString((int)rv_InpPause2StartH));
   s += CfgKv("InpPause2StartM", IntegerToString((int)rv_InpPause2StartM));
   s += CfgKv("InpPause2EndH", IntegerToString((int)rv_InpPause2EndH));
   s += CfgKv("InpPause2EndM", IntegerToString((int)rv_InpPause2EndM));
   s += CfgKv("InpNewsCPI", B01(rv_InpNewsCPI));
   s += CfgKv("InpNewsFed", B01(rv_InpNewsFed));
   s += CfgKv("InpNewsNFP", B01(rv_InpNewsNFP));
   s += CfgKv("InpNewsAllHigh", B01(rv_InpNewsAllHigh));
   s += CfgKv("InpRiskPercent", DoubleToString(rv_InpRiskPercent, 2));
   s += CfgKv("InpRiskBase", IntegerToString(rv_InpRiskBase));
   s += CfgKv("InpRiskUseMinLot", B01(rv_InpRiskUseMinLot));
   s += CfgKv("InpRiskFallback", IntegerToString(rv_InpRiskFallback));
   s += CfgKv("InpDailyLossPct", DoubleToString(rv_InpDailyLossPct, 2));
   s += CfgKv("InpDailyLossMoney", DoubleToString(rv_InpDailyLossMoney, 2));
   s += CfgKv("InpDayStartHour", IntegerToString(rv_InpDayStartHour));
   s += CfgKv("InpDailyLossCloseAll", B01(rv_InpDailyLossCloseAll));
   s += CfgKv("DailyLoss", DoubleToString(g_dlLoss, 2));   // trang thai (khong phai input): dang lo trong ngay
   s += CfgKv("DailyLimit", DoubleToString(g_dlLimit, 2)); // gioi han dang ap (0 = khong bat)
   s += CfgKv("DailyStop", B01(g_dlStop));                 // 1 = dang ngung vao lenh vi lo trong ngay
   return s;
  }

//+------------------------------------------------------------------+
//| QUAN LY VON (v0.8.0, mac dinh TAT)                               |
//| 1) LOT THEO % RUI RO (InpRiskPercent > 0):                       |
//|    lot MOI CHAN = (Balance|Equity x %) / (lo cua 1 lot khi cham  |
//|    SL) / so chan (3, hoac 1 neu InpTP3Only), lam tron XUONG theo |
//|    buoc lot cua san, kep lot toi da. Lo/lot: OrderCalcProfit (san|
//|    tu quy doi tien), du phong = khoang SL / tick size x tick     |
//|    value (loss). Gia vao = phia XA SL hon giua Entry va gia hien |
//|    tai. Tai khoan cent (XAUUSDc...): balance va gia tri tick cung |
//|    tinh theo cent nen lot tu dung. Khong tinh commission.        |
//|    InpMaxTotalLots van ap nhu cu.                                |
//| 2) GIOI HAN LO TRONG NGAY (TOAN tai khoan, gio san):             |
//|    lo = -(lai/lo da dong tu dau ngay + lai/lo dang chay). Cham   |
//|    gioi han thi NGUNG vao lenh moi (tin hieu, thu lai, bu lenh:  |
//|    ack daily_stop) toi moc InpDayStartHour hom sau, huy lenh cho |
//|    cua EA, va dong vi the cua EA neu InpDailyLossCloseAll. Chot  |
//|    luu o Global Variable nen khoi dong lai van giu. Nang gioi han|
//|    cao hon muc luc cham (hoac tat ca 2 nguong) thi bo chot.      |
//| Ban tham chieu bang TypeScript + vi du so: src/shared/risk.ts,   |
//| docs/ea/RISK.md.                                                 |
//+------------------------------------------------------------------+
int VolDigits(double st) { if(st >= 1) return 0; if(st >= 0.1) return 1; if(st >= 0.01) return 2; return 3; }

// Lo (tien tai khoan, > 0) cua 1 lot khi gia chay tu `open` toi `sl`. 0 = khong tinh duoc.
double LossPerLot(string sym, bool buy, double open, double sl)
  {
   if(open <= 0 || sl <= 0 || MathAbs(open - sl) <= 0) return 0;
   double p = 0;
   if(OrderCalcProfit(buy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL, sym, 1.0, open, sl, p) && p < 0) return -p;
   double ts = SymbolInfoDouble(sym, SYMBOL_TRADE_TICK_SIZE);
   double tv = SymbolInfoDouble(sym, SYMBOL_TRADE_TICK_VALUE_LOSS);
   if(tv <= 0) tv = SymbolInfoDouble(sym, SYMBOL_TRADE_TICK_VALUE);
   if(ts <= 0 || tv <= 0) return 0;
   return MathAbs(open - sl) / ts * tv;
  }

// Lot MOI CHAN cua tin hieu. InpRiskPercent = 0: lot co dinh y nhu cu. Tra 0 = bo tin hieu, why = ma ack (risk_lot_small | risk_calc).
double LegLot(string sym, bool buy, double entry, double sl, int n, string &why)
  {
   why = "";
   double fixedLot = NormVol(sym, rv_InpTP3Only ? rv_InpLotPerOrder * 3 : rv_InpLotPerOrder);
   if(rv_InpRiskPercent <= 0) return fixedLot;
   if(n < 1) n = 1;
   double base = (rv_InpRiskBase == 1) ? AccountInfoDouble(ACCOUNT_EQUITY) : AccountInfoDouble(ACCOUNT_BALANCE);
   double money = base * rv_InpRiskPercent / 100.0;
   double px = buy ? SymbolInfoDouble(sym, SYMBOL_ASK) : SymbolInfoDouble(sym, SYMBOL_BID);
   double open = (px > 0) ? (buy ? MathMax(entry, px) : MathMin(entry, px)) : entry;
   double lpl = LossPerLot(sym, buy, open, sl);
   if(money <= 0 || lpl <= 0)
     {
      if(rv_InpRiskFallback == 1) { why = "risk_calc"; Print("OceanRelay: khong tinh duoc lot theo rui ro cho ", sym, " -> bo tin hieu (InpRiskFallback=1)"); return 0; }
      Print("OceanRelay: khong tinh duoc lot theo rui ro cho ", sym, " -> dung lot co dinh ", DoubleToString(fixedLot, 2));
      return fixedLot;
     }
   double mn = SymbolInfoDouble(sym, SYMBOL_VOLUME_MIN), mx = SymbolInfoDouble(sym, SYMBOL_VOLUME_MAX), st = SymbolInfoDouble(sym, SYMBOL_VOLUME_STEP);
   if(st <= 0) st = 0.01;
   double raw = money / lpl / n;
   double lot = MathFloor(raw / st + 1e-9) * st;
   if(mx > 0 && lot > mx) lot = mx;
   lot = NormalizeDouble(lot, VolDigits(st));
   if(lot <= 0 || lot < mn - 1e-9)
     {
      if(!rv_InpRiskUseMinLot)
        {
         why = "risk_lot_small";
         Print("OceanRelay: lot theo rui ro ", DoubleToString(raw, 4), "/chan < lot toi thieu ", DoubleToString(mn, 2), " cua ", sym, " -> bo tin hieu (InpRiskUseMinLot=false)");
         return 0;
        }
      lot = NormalizeDouble(mn, VolDigits(st));
     }
   Print("OceanRelay: lot theo rui ro ", DoubleToString(rv_InpRiskPercent, 2), "% ", rv_InpRiskBase == 1 ? "Equity" : "Balance", " = ", DoubleToString(money, 2),
         " | lo/lot ", DoubleToString(lpl, 2), " | ", n, " chan x ", DoubleToString(lot, VolDigits(st)), " lot (rui ro that ", DoubleToString(lot * n * lpl, 2), ")");
   return lot;
  }

datetime DlDayStart(datetime now)
  {
   long h = (long)MathMax(0, MathMin(23, rv_InpDayStartHour)) * 3600;
   return (datetime)((((long)now - h) / 86400) * 86400 + h);
  }
string DlGv()  { return "OCEANDLS_" + LoginStr(); } // = ngay (yyyymmdd cua moc dau ngay) da cham gioi han
string DlGvL() { return "OCEANDLL_" + LoginStr(); } // = gioi han luc cham

// Moi giay (goi tu EntryBlocked): tinh lo trong ngay, chot khi cham gioi han, bao Server khi trang thai doi.
void DailyLossEval()
  {
   ulong t = GetTickCount64();
   if(t < g_dlNextMs) return;
   g_dlNextMs = t + 1000;
   bool was = g_dlStop;
   if(rv_InpDailyLossPct <= 0 && rv_InpDailyLossMoney <= 0)
     {
      g_dlStop = false; g_dlLoss = 0; g_dlLimit = 0;
      if(was) { g_pingN = 0; Print("OceanRelay: da tat gioi han lo trong ngay -> duoc vao lenh tro lai"); }
      return;
     }
   datetime now = TimeTradeServer();
   datetime ds = DlDayStart(now);
   int today = DayOf(ds);
   double closed = 0;
   if(HistorySelect(ds, now + 60))
     {
      for(int i = HistoryDealsTotal() - 1; i >= 0; i--)
        {
         ulong d = HistoryDealGetTicket(i);
         if(d == 0) continue;
         long ty = HistoryDealGetInteger(d, DEAL_TYPE);
         if(ty != DEAL_TYPE_BUY && ty != DEAL_TYPE_SELL) continue; // bo nap/rut, credit, bonus...
         if((datetime)HistoryDealGetInteger(d, DEAL_TIME) < ds) continue;
         closed += HistoryDealGetDouble(d, DEAL_PROFIT) + HistoryDealGetDouble(d, DEAL_SWAP) + HistoryDealGetDouble(d, DEAL_COMMISSION) + HistoryDealGetDouble(d, DEAL_FEE);
        }
     }
   double fl = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong tk = PositionGetTicket(i);
      if(tk == 0 || !PositionSelectByTicket(tk)) continue;
      fl += PositionGetDouble(POSITION_PROFIT) + PositionGetDouble(POSITION_SWAP);
     }
   double startBal = AccountInfoDouble(ACCOUNT_BALANCE) - closed;
   double pnl = closed + fl;
   g_dlLoss = (pnl < 0) ? -pnl : 0;
   double lim = 0;
   if(rv_InpDailyLossPct > 0 && startBal > 0) lim = startBal * rv_InpDailyLossPct / 100.0;
   if(rv_InpDailyLossMoney > 0 && (lim == 0 || rv_InpDailyLossMoney < lim)) lim = rv_InpDailyLossMoney;
   g_dlLimit = lim;
   bool latched = lim > 0 && GlobalVariableCheck(DlGv()) && (int)GlobalVariableGet(DlGv()) == today
                  && GlobalVariableCheck(DlGvL()) && lim <= GlobalVariableGet(DlGvL()) + 1e-9;
   if(!latched && lim > 0 && g_dlLoss >= lim - 1e-9)
     {
      GlobalVariableSet(DlGv(), (double)today);
      GlobalVariableSet(DlGvL(), lim);
      latched = true;
      Print("OceanRelay: CHAM GIOI HAN LO TRONG NGAY: lo ", DoubleToString(g_dlLoss, 2), " >= ", DoubleToString(lim, 2),
            " -> NGUNG VAO LENH MOI toi ", IntegerToString(rv_InpDayStartHour), ":00 gio san ngay mai", rv_InpDailyLossCloseAll ? ", dong het vi the cua EA" : "");
     }
   g_dlStop = latched;
   if(g_dlStop != was)
     {
      g_pingN = 0; // bao Server/Worker ngay o nhip ping ke tiep (cfg= co DailyStop)
      if(!g_dlStop) Print("OceanRelay: het ngung vi lo trong ngay (sang ngay moi hoac da doi gioi han) -> duoc vao lenh tro lai");
     }
   if(g_dlStop) DailyStopCleanup();
  }

// Dang ngung vi lo trong ngay: huy lenh cho cua EA (se thanh lenh moi khi khop) va dong vi the cua EA neu bat. Toi da 5 giay/lan.
void DailyStopCleanup()
  {
   ulong t = GetTickCount64();
   if(t < g_dlCleanMs) return;
   g_dlCleanMs = t + 5000;
   if(!InpAllowTrading || !TerminalInfoInteger(TERMINAL_CONNECTED)) return;
   for(int i = OrdersTotal() - 1; i >= 0; i--)
     {
      ulong tk = OrderGetTicket(i);
      if(tk == 0 || OrderGetInteger(ORDER_MAGIC) != InpMagic) continue;
      if(!IsPendingType((ENUM_ORDER_TYPE)OrderGetInteger(ORDER_TYPE))) continue;
      if(g_trade.OrderDelete(tk)) { GlobalVariableDel(PxGv(tk)); Print("OceanRelay: huy lenh cho ", tk, " (ngung vi lo trong ngay)"); }
      else Print("OceanRelay: KHONG huy duoc lenh cho ", tk, " retcode=", g_trade.ResultRetcode());
     }
   if(!rv_InpDailyLossCloseAll) return;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong tk = PositionGetTicket(i);
      if(tk == 0 || !PositionSelectByTicket(tk) || PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
      if(g_trade.PositionClose(tk)) Print("OceanRelay: dong vi the ", tk, " (cham gioi han lo trong ngay)");
      else Print("OceanRelay: KHONG dong duoc vi the ", tk, " retcode=", g_trade.ResultRetcode(), " -> thu lai sau 5 giay");
     }
  }

// "" = khong ngung; khac "" = ly do (EntryBlocked tra "daily_stop").
string DailyStopText()
  {
   DailyLossEval();
   if(!g_dlStop) return "";
   return "lo trong ngay " + DoubleToString(g_dlLoss, 2) + " >= gioi han " + DoubleToString(g_dlLimit, 2) + " (toi " + IntegerToString(rv_InpDayStartHour) + ":00 gio san)";
  }

string RiskLabel()
  {
   string l = rv_InpRiskPercent > 0 ? DoubleToString(rv_InpRiskPercent, 2) + "% " + (rv_InpRiskBase == 1 ? "Equity" : "Balance") : "lot co dinh " + DoubleToString(rv_InpLotPerOrder, 2);
   string d = (rv_InpDailyLossPct <= 0 && rv_InpDailyLossMoney <= 0) ? "TAT"
              : DoubleToString(g_dlLoss, 2) + "/" + DoubleToString(g_dlLimit, 2) + (g_dlStop ? " DA NGUNG VAO LENH" : "");
   return "Lot: " + l + " | Lo ngay: " + d;
  }

//+------------------------------------------------------------------+
//| Vao lenh: 3 lenh (hoac 1 lenh neu InpTP3Only) cung SL, TP1/2/3.  |
//| Kiem thu tu cac dieu kien khong phu thuoc gia thi truong roi     |
//| giao cho RunJob (kiem gia, mo lenh, thu lai).                    |
//+------------------------------------------------------------------+
string OnEntrySignal(ulong id, string side, string symbol, string tf, double entry, double sl,
                     double tp1, double tp2, double tp3, int ageSec)
  {
   g_last = StringFormat("#%I64u %s %s %s entry=%.2f sl=%.2f tp1=%.2f tp2=%.2f tp3=%.2f (%ds)", id, side, symbol, tf, entry, sl, tp1, tp2, tp3, ageSec);
   Print("OceanRelay TIN HIEU: ", g_last);
   BarsWarmSignal(symbol, tf); // v0.11.0: giu am lich su cho anh chart cua tin hieu nay
   if(!InpAllowTrading) return "trading_off";
   if(!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED)) { Print("OceanRelay: Algo Trading tat"); return "trading_off"; }
   string blk = EntryBlocked();
   if (blk != "") {
       Print("OceanRelay: bo #", id, " - ", g_blockWhy);
       return blk;
   }
   // Tin hieu qua han thuong: neu bat bu lenh va con trong cua so N giay thi KHONG bo, chuyen sang dat bu lenh cho (Limit/Stop).
   bool stale = (ageSec > rv_InpMaxAgeSec);
   if(stale && !(MakeupOn() && ageSec <= MakeupSec())) { Print("OceanRelay: bo #", id, " qua cu (", ageSec, "s)"); return "too_old"; }
   string sigSymbol = symbol;
   symbol = ResolveSymbol(sigSymbol);
   if(symbol == "") { Print("OceanRelay: khong co symbol ", sigSymbol, " o san nay (kiem OCEAN_SYMBOL_MAP o Gateway)"); return "no_symbol"; }
   if(SymbolInfoDouble(symbol, SYMBOL_POINT) <= 0) return "no_symbol";

   bool buy = (side == "buy");
   // Thu tu muc: mua SL < Entry < TP1 <= TP2 <= TP3, ban nguoc lai (kiem gia thi truong nam trong RunJob, kiem lai moi lan thu).
   bool ok = buy ? (sl < entry && entry < tp1 && tp1 <= tp2 && tp2 <= tp3) : (sl > entry && entry > tp1 && tp1 >= tp2 && tp2 >= tp3);
   if(!ok) { Print("OceanRelay: bo #", id, " SL/TP sai phia so voi Entry"); return "bad_levels"; }
   if (!ApplySlTpExtend(buy, entry, sl, tp1, tp2, tp3))
       return "bad_levels"; // SL/TP thuc te dat len san = goc + muc dieu chinh
   if(g_jobN >= MAX_JOBS) { Print("OceanRelay: bo #", id, " hang doi thu lai day"); return "failed:queue_full"; }

   RetryJob j;
   j.id = id; j.buy = buy; j.symbol = symbol; j.entry = entry; j.sl = sl; j.tp1 = tp1; j.tp2 = tp2; j.tp3 = tp3;
   j.n = rv_InpTP3Only ? 1 : 3;
   string lw = "";
   j.lot = LegLot(symbol, buy, entry, sl, j.n, lw); // QUAN LY VON: lot co dinh (nhu cu) hoac theo % rui ro
   if(j.lot <= 0) return lw;
   if(TotalExposureLots() + j.lot * j.n > rv_InpMaxTotalLots + 1e-9) { Print("OceanRelay: bo #", id, " vuot InpMaxTotalLots"); return "max_lots"; }
   j.seq = 0; j.seqDay = 0; j.marked = false; j.doneMask = 0; j.dropMask = 0; j.pendMask = 0; j.tries = 0; j.lastRc = 0; j.why = "";
   j.recv = TimeTradeServer() - (datetime)ageSec;
   ulong nowMs = GetTickCount64();
   j.deadlineMs = nowMs + (ulong)MathMax(1, rv_InpRetryMaxSec) * 1000;
   j.nextMs = nowMs + (ulong)MathMax(1, rv_InpRetrySec) * 1000;

   if(stale)
     {
      Print("OceanRelay: #", id, " qua han thuong (", ageSec, "s) nhung con trong cua so bu lenh ", MakeupSec(), "s -> dat bu lenh");
      EnsureMarked(j);
      MakeupLegs(j);
      string rs = JobResult(j, false);
      MarkFinal(id, rs);
      Print("OceanRelay: #", id, " (lenh so ", j.seq, ") bu lenh: ", rs);
      return rs;
     }
   if(RunJob(j))
     {
      string res = JobResult(j, false);
      MarkFinal(id, res);
      Print("OceanRelay: #", id, " (lenh so ", j.seq, ") ket qua: ", res);
      return res;
     }
   // Chua mo du vi loi tam thoi (mat ket noi may chu giao dich...): giu lai de thu lai moi InpRetrySec giay.
   g_jobs[g_jobN] = j;
   g_jobN++;
   Print("OceanRelay: #", id, " moi mo ", CountBits(j.doneMask), "/", j.n, " lenh, se thu lai toi da ", rv_InpRetryMaxSec, "s neu gia con trong ", DoubleToString(rv_InpMaxDevPips, 1), " pip");
   return JobResult(j, true);
  }

// Khuon cap nhat (closeStatus): chua biet gia tri cu the nen CHI GHI NHAN, khong tu dong dong/doi SL.
void OnUpdateSignal(ulong id, string side, string status, string symbol, string tf, double entry, double sl, double tp)
  {
   g_last = StringFormat("#%I64u CAP NHAT %s %s %s %s", id, side, status, symbol, tf);
   Print("OceanRelay CAP NHAT: ", g_last);
  }

//+------------------------------------------------------------------+
//| BREAKEVEN: khi lenh TPn (n = InpBETrigger: 1 hoac 2) cua mot tin |
//| hieu chot lai (dong do cham TP), doi SL cac lenh co so TP > n    |
//| con mo cua tin hieu do ve gan GIA VAO THUC TE N don vi.          |
//|  - Chi dich SL theo huong co loi, khong bao gio keo SL ra xa.    |
//|  - Chi lam khi InpAllowTrading bat (cung cong tac tong).         |

//|  - Lenh TPn dong vi SL/dong tay/stop out thi KHONG doi SL.       |
//|  - Can tai khoan HEDGING (3 lenh rieng, TP khac nhau).           |
//|  - InpTP3Only (1 lenh duy nhat) thi BreakEven khong co tac dung. |
//+------------------------------------------------------------------+
#define BE_MAX_TRY 300 // so lan thu toi da / nhom lenh (moi giay 1 lan)

// Moi nhom lenh (3 chan cua 1 tin hieu) duoc dinh danh bang khoa = ngay*10000 + so thu tu trong ngay,
// vi so thu tu tren comment bat dau lai moi ngay. Ngay lay theo thoi gian mo lenh (POSITION_TIME).
ulong g_beKey[64];
int   g_beTry[64];
int   g_beN = 0;

  string BeLabel() {
      if (!rv_InpBEEnable)
          return "TAT";
      return "BAT (sau TP" + IntegerToString((int)rv_InpBETrigger) + ", SL " + (rv_InpBELockProfit ? "khoa lai " : "phia lo ") + DoubleToString(MathAbs(rv_InpBEOffset), 2) + (rv_InpBEUnit == BE_UNIT_PIPS ? " pip" : " gia") + " so voi gia vao)";
  }

ulong BeKeyOf(int day, int seq) { return (ulong)day * 10000 + (ulong)seq; }
string BeGv(ulong key) { return "OCEANBE_" + (string)AccountInfoInteger(ACCOUNT_LOGIN) + "_" + (string)key; }

// Tang va tra ve so lan da thu cua nhom lenh nay (de khong thu mai mai).
int BeBump(ulong key)
  {
   for(int i = 0; i < g_beN; i++)
      if(g_beKey[i] == key) { g_beTry[i]++; return g_beTry[i]; }
   if(g_beN < 64) { g_beKey[g_beN] = key; g_beTry[g_beN] = 1; g_beN++; return 1; }
   for(int i = 1; i < 64; i++) { g_beKey[i - 1] = g_beKey[i]; g_beTry[i - 1] = g_beTry[i]; }
   g_beKey[63] = key; g_beTry[63] = 1;
   return 1;
  }

// Doc so thu tu va so TP tu comment "<InpComment>#<so>/TP<n>". false = khong phai lenh cua EA.
bool ParseComment(string cm, int &seq, int &tpn)
  {
   string pre = InpComment + "#";
   int pl = StringLen(pre);
   if(StringFind(cm, pre) != 0) return false;
   int slash = StringFind(cm, "/TP", pl);
   if(slash < 0) return false;
   long v = StringToInteger(StringSubstr(cm, pl, slash - pl));
   long t = StringToInteger(StringSubstr(cm, slash + 3));
   if(v <= 0 || t < 1 || t > 3) return false;
   seq = (int)v;
   tpn = (int)t;
   return true;
  }

  double BeOffsetPrice(string sym) {
      double off = MathAbs(rv_InpBEOffset);
      if (rv_InpBEUnit == BE_UNIT_PIPS)
          off = off * SymbolInfoDouble(sym, SYMBOL_POINT) * 10.0;
      return off;
  }

// 1 = lenh TPn cua nhom da dong do cham TP; 0 = dong vi ly do khac (SL, dong tay...); -1 = chua thay trong lich su.
// tRef = thoi gian mo cua mot lenh con lai trong nhom: chi nhan deal mo lenh TPn trong +-300 giay quanh moc nay,
// nen lenh cung so thu tu cua ngay khac khong bi nham.
int TpClosedByTp(int seq, int n, datetime tRef)
  {
   // Chan bu (lenh cho khop sau) co the mo muon hon cac chan khac toi InpMakeupExpirySec giay: noi rong cua so.
   long tol = 300 + (MakeupOn() ? (long)MakeupSec() : 0);
   if(!HistorySelect(tRef - (datetime)(tol + 300), TimeCurrent() + 60)) return -1;
   string want = InpComment + "#" + IntegerToString(seq) + "/TP" + IntegerToString(n);
   int total = HistoryDealsTotal();
   for(int i = total - 1; i >= 0; i--)
     {
      ulong d = HistoryDealGetTicket(i);
      if(d == 0) continue;
      if(HistoryDealGetInteger(d, DEAL_MAGIC) != InpMagic) continue;
      if(HistoryDealGetInteger(d, DEAL_ENTRY) != DEAL_ENTRY_IN) continue;
      if(HistoryDealGetString(d, DEAL_COMMENT) != want) continue;
      datetime dt = (datetime)HistoryDealGetInteger(d, DEAL_TIME);
      if(MathAbs((long)dt - (long)tRef) > tol) continue;
      long pid = HistoryDealGetInteger(d, DEAL_POSITION_ID);
      for(int j = total - 1; j >= 0; j--)
        {
         ulong o = HistoryDealGetTicket(j);
         if(o == 0 || HistoryDealGetInteger(o, DEAL_POSITION_ID) != pid) continue;
         long en = HistoryDealGetInteger(o, DEAL_ENTRY);
         if(en == DEAL_ENTRY_OUT || en == DEAL_ENTRY_INOUT || en == DEAL_ENTRY_OUT_BY)
            return (HistoryDealGetInteger(o, DEAL_REASON) == DEAL_REASON_TP) ? 1 : 0;
        }
      return -1;
     }
   return -1;
  }

// Doi SL cac lenh con mo (so TP > n) cua nhom (seq, day). true = moi lenh da o SL moi hoac tot hon.
bool ApplyBreakEven(int seq, int day, int n)
  {
   bool allOk = true;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong tk = PositionGetTicket(i);
      if(tk == 0 || !PositionSelectByTicket(tk)) continue;
      if(PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
      int ps, tpn;
      if(!ParseComment(PositionGetString(POSITION_COMMENT), ps, tpn) || ps != seq || tpn <= n) continue;
      if(DayOf((datetime)PositionGetInteger(POSITION_TIME)) != day) continue;

      string sym = PositionGetString(POSITION_SYMBOL);
      bool buy = (PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY);
      double open = PositionGetDouble(POSITION_PRICE_OPEN);
      double curSl = PositionGetDouble(POSITION_SL);
      double tp = PositionGetDouble(POSITION_TP);
      double pt = SymbolInfoDouble(sym, SYMBOL_POINT);
      int dg = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
      double off = BeOffsetPrice(sym);
      double want = buy ? (rv_InpBELockProfit ? open + off : open - off) : (rv_InpBELockProfit ? open - off : open + off);
      want = NormalizeDouble(want, dg);

      // SL hien tai da tot hon hoac bang muc moi: khong dong vao (khong bao gio keo SL ra xa).
      if(curSl > 0 && (buy ? curSl >= want - pt / 2 : curSl <= want + pt / 2)) continue;

      // SL moi phai cach gia thi truong it nhat stops level (BUY: duoi Bid, SELL: tren Ask).
      double minDist = (double)SymbolInfoInteger(sym, SYMBOL_TRADE_STOPS_LEVEL) * pt;
      double bid = SymbolInfoDouble(sym, SYMBOL_BID), ask = SymbolInfoDouble(sym, SYMBOL_ASK);
      bool valid = buy ? (want < bid - minDist) : (want > ask + minDist);
      if(!valid) { allOk = false; continue; }

      if(g_trade.PositionModify(tk, want, tp) && (g_trade.ResultRetcode() == TRADE_RETCODE_DONE || g_trade.ResultRetcode() == TRADE_RETCODE_PLACED))
         Print("OceanRelay BREAKEVEN: lenh so ", seq, " TP", tpn, " ticket ", tk, " SL ", DoubleToString(curSl, dg), " -> ", DoubleToString(want, dg));
      else
        {
         allOk = false;
         Print("OceanRelay BREAKEVEN: doi SL ticket ", tk, " that bai retcode=", g_trade.ResultRetcode(), " ", g_trade.ResultRetcodeDescription());
        }
     }
   return allOk;
  }

// Chay moi giay. Nhe khi khong co viec: chi quet danh sach vi the dang mo.
void ManageBreakEven()
  {
   if(!rv_InpBEEnable || !InpAllowTrading) return;
   if(!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED)) return;
   int trig = (int)rv_InpBETrigger;

   ulong    keys[32];
   int      seqs[32];
   int      days[32];
   int      mask[32];   // bit (n-1) = lenh TPn cua nhom dang con mo
   datetime tref[32];   // thoi gian mo cua 1 lenh trong nhom
   int      cnt = 0;
   for(int i = 0; i < PositionsTotal(); i++)
     {
      ulong tk = PositionGetTicket(i);
      if(tk == 0 || !PositionSelectByTicket(tk)) continue;
      if(PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
      int seq, tpn;
      if(!ParseComment(PositionGetString(POSITION_COMMENT), seq, tpn)) continue;
      datetime ot = (datetime)PositionGetInteger(POSITION_TIME);
      int day = DayOf(ot);
      ulong key = BeKeyOf(day, seq);
      int g = -1;
      for(int k = 0; k < cnt; k++) if(keys[k] == key) { g = k; break; }
      if(g < 0)
        {
         if(cnt >= 32) continue;
         g = cnt++;
         keys[g] = key; seqs[g] = seq; days[g] = day; mask[g] = 0; tref[g] = ot;
        }
      mask[g] |= (1 << (tpn - 1));
     }

   for(int g = 0; g < cnt; g++)
     {
      bool trigOpen = ((mask[g] >> (trig - 1)) & 1) != 0;
      bool laterOpen = (mask[g] >> trig) != 0; // con lenh co so TP lon hon trig
      if(trigOpen || !laterOpen) continue;      // chua toi luc, hoac khong con lenh nao de doi
      ulong key = keys[g];
      if(HasPendingLeg(seqs[g], days[g], trig)) continue; // chan TP<=trig con dang cho khop (lenh bu): chua toi luc doi SL
      if(GlobalVariableCheck(BeGv(key))) continue; // da xu ly (xong hoac bo qua)

      int r = TpClosedByTp(seqs[g], trig, tref[g]);
      if(r == 0)
        {
         GlobalVariableSet(BeGv(key), 0);
         Print("OceanRelay BREAKEVEN: lenh so ", seqs[g], " (", days[g], ") TP", trig, " dong khong phai do cham TP -> khong doi SL");
         continue;
        }
      if(r == 1 && ApplyBreakEven(seqs[g], days[g], trig))
        {
         GlobalVariableSet(BeGv(key), 1);
         continue;
        }
      if(BeBump(key) >= BE_MAX_TRY)
        {
         GlobalVariableSet(BeGv(key), 0);
         Print("OceanRelay BREAKEVEN: lenh so ", seqs[g], " (", days[g], ") bo cuoc sau ", BE_MAX_TRY, " lan thu (",
               r < 0 ? "khong thay deal dong TP trong lich su" : "SL moi khong hop le/bi san tu choi", ")");
        }
     }
  }

  //+------------------------------------------------------------------+
  //| SL VE TP1 KHI DAT TP2 (InpSLToTP1AfterTP2): khi lenh TP2 cua mot |
  //| tin hieu chot lai do cham TP thi lenh TP3 con lai doi SL ve GIA  |
  //| TP1 cua chinh tin hieu do (TP1 da bao gom InpTP1Extend).         |
  //|  - Chi dich SL theo huong co loi, khong bao gio keo SL ra xa.    |
  //|  - Moi nhom lenh chi lam mot lan: Global Variable                |
  //|    OCEANT1_<login>_<yyyymmdd*10000+so>.                          |
  //|  - Chay doc lap voi BreakEven; neu ca hai bat thi SL nao co loi  |
  //|    hon se duoc giu (TP1 tot hon gia vao).                        |
  //+------------------------------------------------------------------+
#define T1_KEY_OFFSET ((ulong)10000000000000)

  string T1Gv(ulong key) {
      return "OCEANT1_" + (string)AccountInfoInteger(ACCOUNT_LOGIN) + "_" + (string)key;
  }

  // Lay gia TP1 cua nhom: lenh TP1 con mo -> TP cua no; da dong -> TP luc dong (DEAL_TP), khong co thi gia khop. false = khong tim thay.
  bool GetTp1Price(int seq, int day, datetime tRef, double& px) {
      for (int i = PositionsTotal() - 1; i >= 0; i--) {
          ulong tk = PositionGetTicket(i);
          if (tk == 0 || !PositionSelectByTicket(tk))
              continue;
          if (PositionGetInteger(POSITION_MAGIC) != InpMagic)
              continue;
          int ps, tpn;
          if (!ParseComment(PositionGetString(POSITION_COMMENT), ps, tpn) || ps != seq || tpn != 1)
              continue;
          if (DayOf((datetime)PositionGetInteger(POSITION_TIME)) != day)
              continue;
          double t = PositionGetDouble(POSITION_TP);
          if (t > 0) {
              px = t;
              return true;
          }
      }
      long tol = 300 + (MakeupOn() ? (long)MakeupSec() : 0);
      if (!HistorySelect(tRef - (datetime)(tol + 300), TimeCurrent() + 60))
          return false;
      string want = InpComment + "#" + IntegerToString(seq) + "/TP1";
      int total = HistoryDealsTotal();
      for (int i = total - 1; i >= 0; i--) {
          ulong d = HistoryDealGetTicket(i);
          if (d == 0)
              continue;
          if (HistoryDealGetInteger(d, DEAL_MAGIC) != InpMagic)
              continue;
          if (HistoryDealGetInteger(d, DEAL_ENTRY) != DEAL_ENTRY_IN)
              continue;
          if (HistoryDealGetString(d, DEAL_COMMENT) != want)
              continue;
          datetime dt = (datetime)HistoryDealGetInteger(d, DEAL_TIME);
          if (MathAbs((long)dt - (long)tRef) > tol)
              continue;
          long pid = HistoryDealGetInteger(d, DEAL_POSITION_ID);
          for (int j = total - 1; j >= 0; j--) {
              ulong o = HistoryDealGetTicket(j);
              if (o == 0 || HistoryDealGetInteger(o, DEAL_POSITION_ID) != pid)
                  continue;
              long en = HistoryDealGetInteger(o, DEAL_ENTRY);
              if (en == DEAL_ENTRY_OUT || en == DEAL_ENTRY_INOUT || en == DEAL_ENTRY_OUT_BY) {
                  double t = HistoryDealGetDouble(o, DEAL_TP);
                  px = (t > 0) ? t : HistoryDealGetDouble(o, DEAL_PRICE);
                  return px > 0;
              }
          }
          return false;
      }
      return false;
  }

  // Doi SL cac lenh TP3 con mo cua nhom (seq, day) ve gia px. true = moi lenh da o SL moi hoac tot hon.
  bool ApplySlToTp1(int seq, int day, double px) {
      bool allOk = true;
      for (int i = PositionsTotal() - 1; i >= 0; i--) {
          ulong tk = PositionGetTicket(i);
          if (tk == 0 || !PositionSelectByTicket(tk))
              continue;
          if (PositionGetInteger(POSITION_MAGIC) != InpMagic)
              continue;
          int ps, tpn;
          if (!ParseComment(PositionGetString(POSITION_COMMENT), ps, tpn) || ps != seq || tpn != 3)
              continue;
          if (DayOf((datetime)PositionGetInteger(POSITION_TIME)) != day)
              continue;

          string sym = PositionGetString(POSITION_SYMBOL);
          bool buy = (PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY);
          double curSl = PositionGetDouble(POSITION_SL);
          double tp = PositionGetDouble(POSITION_TP);
          double pt = SymbolInfoDouble(sym, SYMBOL_POINT);
          int dg = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
          double want = NormalizeDouble(px, dg);

          // SL hien tai da tot hon hoac bang muc moi: khong dong vao (khong bao gio keo SL ra xa).
          if (curSl > 0 && (buy ? curSl >= want - pt / 2 : curSl <= want + pt / 2))
              continue;

          // SL moi phai cach gia thi truong it nhat stops level (BUY: duoi Bid, SELL: tren Ask).
          double minDist = (double)SymbolInfoInteger(sym, SYMBOL_TRADE_STOPS_LEVEL) * pt;
          double bid = SymbolInfoDouble(sym, SYMBOL_BID), ask = SymbolInfoDouble(sym, SYMBOL_ASK);
          bool valid = buy ? (want < bid - minDist) : (want > ask + minDist);
          if (!valid) {
              allOk = false;
              continue;
          }

          if (g_trade.PositionModify(tk, want, tp) && (g_trade.ResultRetcode() == TRADE_RETCODE_DONE || g_trade.ResultRetcode() == TRADE_RETCODE_PLACED))
              Print("OceanRelay SL->TP1: lenh so ", seq, " TP", tpn, " ticket ", tk, " SL ", DoubleToString(curSl, dg), " -> ", DoubleToString(want, dg));
          else {
              allOk = false;
              Print("OceanRelay SL->TP1: doi SL ticket ", tk, " that bai retcode=", g_trade.ResultRetcode(), " ", g_trade.ResultRetcodeDescription());
          }
      }
      return allOk;
  }

  string T1Label() {
      return (InpSLToTP1AfterTP2 && !rv_InpTP3Only) ? "BAT (TP2 chot -> SL TP3 ve TP1)" : "TAT";
  }

  // Chay moi giay. Nhe khi khong co viec: chi quet danh sach vi the dang mo.
  void ManageSlToTP1() {
      if (!InpSLToTP1AfterTP2 || !InpAllowTrading || rv_InpTP3Only)
          return;
      if (!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED))
          return;

      ulong keys[32];
      int seqs[32];
      int days[32];
      int mask[32]; // bit (n-1) = lenh TPn cua nhom dang con mo
      datetime tref[32];
      int cnt = 0;
      for (int i = 0; i < PositionsTotal(); i++) {
          ulong tk = PositionGetTicket(i);
          if (tk == 0 || !PositionSelectByTicket(tk))
              continue;
          if (PositionGetInteger(POSITION_MAGIC) != InpMagic)
              continue;
          int seq, tpn;
          if (!ParseComment(PositionGetString(POSITION_COMMENT), seq, tpn))
              continue;
          datetime ot = (datetime)PositionGetInteger(POSITION_TIME);
          int day = DayOf(ot);
          ulong key = BeKeyOf(day, seq);
          int g = -1;
          for (int k = 0; k < cnt; k++)
              if (keys[k] == key) {
                  g = k;
                  break;
              }
          if (g < 0) {
              if (cnt >= 32)
                  continue;
              g = cnt++;
              keys[g] = key;
              seqs[g] = seq;
              days[g] = day;
              mask[g] = 0;
              tref[g] = ot;
          }
          mask[g] |= (1 << (tpn - 1));
      }

      for (int g = 0; g < cnt; g++) {
          bool tp3Open = ((mask[g] >> 2) & 1) != 0;
          bool tp2Open = ((mask[g] >> 1) & 1) != 0;
          if (!tp3Open || tp2Open)
              continue; // chua toi luc (TP2 con mo) hoac khong con lenh TP3
          ulong key = keys[g];
          if (HasPendingLeg(seqs[g], days[g], 2))
              continue; // chan TP1/TP2 con dang cho khop (lenh bu): chua toi luc
          if (GlobalVariableCheck(T1Gv(key)))
              continue; // da xu ly (xong hoac bo qua)

          int r = TpClosedByTp(seqs[g], 2, tref[g]);
          if (r == 0) {
              GlobalVariableSet(T1Gv(key), 0);
              Print("OceanRelay SL->TP1: lenh so ", seqs[g], " (", days[g], ") TP2 dong khong phai do cham TP -> khong doi SL");
              continue;
          }
          double px = 0;
          if (r == 1 && GetTp1Price(seqs[g], days[g], tref[g], px) && ApplySlToTp1(seqs[g], days[g], px)) {
              GlobalVariableSet(T1Gv(key), 1);
              continue;
          }
          if (BeBump(key + T1_KEY_OFFSET) >= BE_MAX_TRY) {
              GlobalVariableSet(T1Gv(key), 0);
              Print("OceanRelay SL->TP1: lenh so ", seqs[g], " (", days[g], ") bo cuoc sau ", BE_MAX_TRY, " lan thu (",
                    r < 0 ? "khong thay deal dong TP2 trong lich su" : (px <= 0 ? "khong tim thay gia TP1" : "SL moi khong hop le/bi san tu choi"), ")");
          }
      }
  }

void UpdateComment(bool ok)
  {
    Comment("OceanRelay ", EA_VER, InpAllowTrading ? "  [DANH LENH: BAT]" : "  [CHI THEO DOI]", "\n",
            ok ? "Gateway: OK" : "Gateway: LOI (xem tab Experts)", "\n",
            g_remoteOff ? "NHAN TIN HIEU: TAT TU XA (bat lai tren trang Worker)" : "Nhan tin hieu: BAT", "\n",
            "Sai so gia: ", rv_InpMaxDevPips > 0 ? DoubleToString(rv_InpMaxDevPips, 1) + " pip" : "khong kiem", "   Cho thu lai: ", IntegerToString(g_jobN), " tin hieu", "\n",
            "BreakEven: ", BeLabel(), "\n",
            "SL->TP1 (sau TP2): ", T1Label(), "\n",
            "Bu lenh: ", MakeupLabel(), "\n",
            "Quan ly von: ", RiskLabel(), "\n",
            BlockLabel(), "\n",
            "Tin hieu cuoi: ", g_last);
}