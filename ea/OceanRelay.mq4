//+------------------------------------------------------------------+
//| OceanRelay.mq4  v0.3.0  (DANH LENH + BREAKEVEN + BU LENH)       |
//| Ban MT4 (MQL4) cua OceanRelay.mq5, giu nguyen chuc nang.         |
//| Ping Gateway cuc bo moi InpPingSec giay: gui tai khoan + lenh    |
//| dang mo, nhan tin hieu OCEAN (da duoc Gateway kiem chu ky HMAC), |
//| mo 3 lenh cung Entry/SL voi TP1/TP2/TP3, ack ket qua.            |
//| v0.3.0: BU LENH (tuy chon, mac dinh TAT): chan nao con thieu     |
//| (loi san/terminal, gia di xa, tin hieu den tre/EA khong phan hoi)|
//| thi DAT BU lenh cho (Limit/Stop) tai Entry cua Signal, tu huy sau|
//| N giay (InpMakeupExpirySec). EA bao Setup + lenh cho len Server. |
//| v0.7.0: HOI NHANH: ngoai ping day du moi InpPingSec giay, EA hoi |
//| Gateway "co gi moi" moi InpFastPollMs (250 ms) bang goi tin nhe  |
//| (/v1/poll, chi login + ack). Gateway cu khong co /v1/poll thi EA |
//| tu quay ve nhip cu. Viec moi giay (BE, loc gio...) giu nhip 1s.  |
//| v0.5.1: them InpSLToTP1AfterTP2 (mac dinh TAT): TP2 chot lai thi|
//| SL lenh TP3 con lai doi ve gia TP1.                              |
//| BreakEven (tuy chon, mac dinh TAT): khi lenh TP1 (hoac TP2) chot |
//| lai thi doi SL cac lenh con lai ve gan gia vao N don vi.         |
//| EA chi noi chuyen voi Gateway/Server tren VPS (khong goi Worker).|
//| LOC GIO + LOC TIN MANH (moi): ngung VAO THEM lenh theo khung gio |
//| (VD 23:00-05:00, 07:30-08:03) va quanh tin nhap tay (-30p/+5p).  |
//| MT4 khong co lich kinh te: tin CPI/Fed/NFP nhap tay theo ngay gio|
//| MAC DINH InpAllowTrading=false: chi theo doi, KHONG dat lenh.    |
//| v0.8.0: LICH SU LENH DA DONG (dl=) + tien te tai khoan (cur=)    |
//| de Server ve anh tong ket loi nhuan gui Telegram. Khong doi cach |
//| vao lenh. EA cu van chay, chi khong co anh tong ket.             |
//| v0.9.0: NEN CHO ANH CHART: Gateway gui dong C|id|SYM|TF|N,       |
//| EA tra nen OHLC (gio UTC) o lan hoi ke tiep bang bars=. Ping     |
//| day du bao cap=bars (Gateway chi gui C| cho EA moi). Khong doi   |
//| cach vao lenh.                                                   |
//| v0.10.0: NEN DUNG GIO: MT4 tra lich su CU cua symbol/khung khong |
//| mo chart (loi 4066, du lieu sai toi khi tai xong). EA cho lich su|
//| dong bo (nen cuoi chua tick cuoi) toi 4 giay, giu am cac symbol |
//| da hoi (doc iTime moi 30 giay), gui kem dong @ (gio san, TimeGMT,|
//| tick cuoi, dong bo) de Server chi ve anh khi nen dung gio Entry. |
//| v0.11.0: lich su co LO (VD nen toi 13:05 roi nhay 14:45: MT4 chi |
//| dung nen tu tick moi, khong tai lai doan thieu khi chart khong   |
//| mo): EA tu mo chart symbol/khung do (InpBarsOpenChart) de MT4 tai|
//| lich su va giu cap nhat; Server chan anh co lo. Bao cap=bars,mt4.|
//| v0.7.0: QUAN LY VON (mac dinh TAT): lot theo % rui ro tu khoang  |
//| SL (InpRiskPercent) + gioi han lo trong ngay (InpDailyLoss...).  |
//| Chua duoc bien dich tren MT4 that: thu tren DEMO truoc.          |
//| Dat http://127.0.0.1:47860 vao Tools > Options > Expert Advisors |
//| > Allow WebRequest for listed URL (doi cong thi sua InpGateway). |
//| MT4 bao err=5200 neu URL co cong: dung InpGateway=http://127.0.0.1|
//| (khong cong) + netsh portproxy cong 80 -> cong Gateway (xem docs).|
//+------------------------------------------------------------------+
#property copyright "Ocean Relay"
#property version "1.00"
#property strict

#include <stdlib.mqh>

#define EA_VER "0.11.0"

input string InpGateway = "http://127.0.0.1:47860"; // Gateway cuc bo (phai nam trong Allow WebRequest)
input int InpPingSec = 2;                           // Nhip ping (giay, toi thieu 1)
input int InpTimeoutMs = 1500;                      // Timeout WebRequest (ms)
input int InpFastPollMs = 250;                      // Hoi nhanh tin hieu moi (ms, 50-1000; 0 = tat, chi ping moi InpPingSec giay nhu cu)
input int InpFastTimeoutMs = 500;                   // Timeout hoi nhanh (ms): Gateway cham hon thi bo lan nay, khong treo EA
input string InpTerminalId = "";                    // De trong = login@server
input bool InpAutoSymbol = true;                    // Ten symbol khong khop thi tim ten gan nhat o san (XAUUSD -> XAUUSDm, XAUUSD.a ...)

enum ENUM_BE_TRIGGER {
    BE_AFTER_TP1 = 1,
    BE_AFTER_TP2 = 2
};
enum ENUM_BE_UNIT {
    BE_UNIT_PRICE = 0,
    BE_UNIT_PIPS = 1
};
enum ENUM_TIME_SOURCE { TIME_SOURCE_LOCAL = 0,  // Gio VPS (gio Local cua may tinh) - MAC DINH
                        TIME_SOURCE_SERVER = 1, // Gio Broker (gio may chu giao dich)
                        TIME_SOURCE_UTC = 2 };  // Gio UTC/GMT

input group "=== DANH LENH (mac dinh TAT) ===" input bool InpAllowTrading = false; // CONG TAC TONG: false = chi theo doi, khong dat lenh
input double InpLotPerOrder = 0.01;                                                // Lot moi lenh (moi tin hieu mo 3 lenh = 3 x lot nay)
input double InpMaxTotalLots = 0.30;                                               // Tong lot cac lenh dang mo cua EA (magic nay) toi da
input int InpMaxAgeSec = 60;                                                       // Bo tin hieu cu hon so giay nay
input int InpMaxDevPoints = 500;                                                   // Bo neu gia hien tai lech Entry qua so point nay (0 = khong kiem)
input int InpSlippagePts = 30;                                                     // Truot gia toi da khi khop (point)
input bool InpTP3Only = false;                                                     // true: chi mo 1 lenh toan bo (lot x3) voi TP3
input int InpMagic = 20261109;                                                     // Magic number cua EA (de nhan lenh cua chinh no)
input string InpComment = "OCEAN";                                                 // Tien to comment lenh

input group "=== SL/TP MO RONG (xa hon gia goc cua tin hieu) ==="
input double InpSLExtend  = 0.0;                     // SL xa hon X gia so voi SL goc (BUY: SL thap hon, SELL: SL cao hon). 0 = giu nguyen. Nhap AM (VD -0.5) = SL GAN lai 0.5 gia
input double InpTP1Extend = 0.5;                     // TP1 xa hon TP1 goc X gia (BUY: cao hon, SELL: thap hon). Mac dinh 0.5 gia (XAUUSD: 0.5 USD). 0 = giu nguyen. Nhap AM (VD -0.5) = TP1 GAN lai 0.5 gia
input double InpTP2Extend = 0.5;                     // TP2 xa hon TP2 goc X gia. Mac dinh 0.5 gia. 0 = giu nguyen. Am = TP2 GAN lai
input double InpTP3Extend = 0.5;                     // TP3 xa hon TP3 goc X gia (cung ap dung khi InpTP3Only = true). Mac dinh 0.5 gia. 0 = giu nguyen. Am = TP3 GAN lai

input group "=== BREAKEVEN (mac dinh TAT) ===" input bool InpBEEnable = false; // BAT/TAT BreakEven (chi hoat dong khi InpAllowTrading = true)
input ENUM_BE_TRIGGER InpBETrigger = BE_AFTER_TP1;                             // Kich hoat khi: TP1 chot lai (doi SL TP2+TP3) hoac TP2 chot lai (doi SL TP3)
input double InpBEOffset = 3.0;                                                // N: khoang cach tu GIA VAO toi SL moi (>= 0)
input ENUM_BE_UNIT InpBEUnit = BE_UNIT_PRICE;                                  // Don vi N: GIA (XAUUSD: 3.0 = 3 USD) hoac PIP (1 pip = 10 point)
input bool InpBELockProfit = false;                                            // false: SL phia LO (BUY: Entry-N, SELL: Entry+N). true: khoa lai (BUY: Entry+N, SELL: Entry-N)

input group "=== DOI SL VE TP1 KHI DAT TP2 (mac dinh TAT) ===" input bool InpSLToTP1AfterTP2 = false; // BAT/TAT: khi lenh TP2 chot lai do cham TP thi doi SL lenh TP3 con lai ve GIA TP1 (chi dich theo huong co loi; chi hoat dong khi InpAllowTrading = true; vo hieu khi InpTP3Only = true)

input group "=== BU LENH (mac dinh TAT) ===" input bool InpMakeupEnable = false; // BAT/TAT bu lenh: chan TP1/2/3 con thieu thi dat Limit/Stop tai Entry (chi hoat dong khi InpAllowTrading = true)
input int InpMakeupExpirySec = 300;                                              // N: bu cho tin hieu khong qua N giay tuoi (ke ca da qua InpMaxAgeSec); lenh cho tu huy sau N giay ke tu luc tin hieu phat ra (30..1800)

input group "=== QUAN LY VON: LOT THEO % RUI RO + GIOI HAN LO TRONG NGAY (mac dinh TAT) ==="
input double InpRiskPercent = 0.0;          // % rui ro MOI TIN HIEU (tong cac chan TP1/2/3 neu cung cham SL), 0..20. 0 = TAT: dung lot co dinh InpLotPerOrder nhu cu
input int InpRiskBase = 0;                  // Tinh % theo: 0 = Balance, 1 = Equity
input bool InpRiskUseMinLot = false;        // Lot tinh ra nho hon lot toi thieu cua san: true = van vao lot toi thieu (rui ro that LON hon %), false = bo tin hieu (ack risk_lot_small)
input int InpRiskFallback = 0;              // Khong tinh duoc lot theo rui ro (san khong bao gia tri tick...): 0 = dung lot co dinh InpLotPerOrder, 1 = bo tin hieu (ack risk_calc)
input double InpDailyLossPct = 0.0;         // Lo toi da trong ngay: % balance DAU NGAY (lo da dong + dang chay, TOAN tai khoan). 0 = TAT. Tab Account History phai hien du lich su tu dau ngay
input double InpDailyLossMoney = 0.0;       // Lo toi da trong ngay: so tien theo TIEN TAI KHOAN (tai khoan cent nhap theo cent: 1000 = 10 USD). 0 = TAT. Bat ca 2 thi nguong nho hon thang
input int InpDayStartHour = 0;              // Gio bat dau ngay giao dich (GIO SAN, 0..23). Cham gioi han thi ngung vao lenh toi moc nay hom sau
input bool InpDailyLossCloseAll = false;    // Cham gioi han: true = dong het lenh cua EA (magic nay). Lenh cho (bu lenh) cua EA luon bi huy

input group "===== LOC GIO NGUNG VAO LENH (PAUSE TIME FILTER) =====" input bool InpUsePauseFilter = true; // Bat/Tat loc gio ngung vao lenh (Tat = bo qua toan bo Khung 1/2 ben duoi; chi chan VAO THEM lenh, KHONG dong lenh dang mo)
input ENUM_TIME_SOURCE InpFilterTimeSource = TIME_SOURCE_LOCAL;                                           // Nguon gio dung cho Khung gio ngung + gio tin nhap tay (Mac dinh = Gio VPS tuc gio Local cua may tinh)

input string _SP1 = "--- Khung 1: Dem 23:00 den 05:00 (cho phep qua nua dem; ngung vao them lenh) ---"; // ---
input bool InpPause1On = true;                                                                          // Bat/Tat Khung 1
input int InpPause1StartH = 23;                                                                         // Gio bat dau ngung
input int InpPause1StartM = 0;                                                                          // Phut bat dau ngung
input int InpPause1EndH = 5;                                                                            // Gio ket thuc ngung (nho hon gio bat dau = qua nua dem)
input int InpPause1EndM = 0;                                                                            // Phut ket thuc ngung

input string _SP2 = "--- Khung 2: 07:30 den 08:03 (ngung vao them lenh) ---"; // ---
input bool InpPause2On = true;                                                // Bat/Tat Khung 2
input int InpPause2StartH = 7;                                                // Gio bat dau ngung
input int InpPause2StartM = 30;                                               // Phut bat dau ngung
input int InpPause2EndH = 8;                                                  // Gio ket thuc ngung
input int InpPause2EndM = 3;                                                  // Phut ket thuc ngung (het phut nay la duoc vao lenh lai, VD 08:03:00)

input group "===== LOC TIN MANH (NEWS FILTER) =====" input bool InpUseNewsFilter = true; // Bat/Tat tranh giao dich quanh tin manh (chi chan VAO THEM lenh, KHONG dong lenh dang mo)
input int InpNewsBeforeMin = 30;                                                         // Ngung vao lenh TRUOC gio tin N phut (0..720)
input int InpNewsAfterMin = 5;                                                           // Ngung vao lenh SAU gio tin N phut (0..720)

input string _SN1 = "--- Loai tin tu dong (MT5: lay tu Lich kinh te MT5 | MT4: khong co lich, dung danh sach nhap tay ben duoi) ---"; // ---
input string InpNewsCurrency = "USD";                                                                                                 // Dong tien cua tin can tranh (MT5 tu dong)
input bool InpNewsCPI = true;                                                                                                         // Tin CPI (lam phat My: CPI, Core CPI, ...)
input bool InpNewsFed = true;                                                                                                         // Tin Fed (FOMC, quyet dinh lai suat, hop bao, bien ban, Chu tich Fed phat bieu)
input bool InpNewsNFP = true;                                                                                                         // Tin Nonfarm Payrolls (NFP - bang luong phi nong nghiep My)
input bool InpNewsAllHigh = false;                                                                                                    // Chan MOI tin muc anh huong CAO (High impact) cua dong tien tren
input string InpNewsExtraWords = "";                                                                                                  // Tu khoa ten tin bo sung, ngan bang dau ; (VD: PPI;Retail Sales;ISM)

input string _SN2 = "--- Tin nhap tay (MT4 + MT5): moi tin dang yyyy.mm.dd hh:mm, ngan bang dau ; theo Nguon gio da chon o tren ---"; // ---
input string InpNewsManual1 = "";                                                                                                     // Danh sach tin nhap tay 1 (VD: 2026.12.04 20:30;2026.12.10 20:30)
input string InpNewsManual2 = "";                                                                                                     // Danh sach tin nhap tay 2 (dung khi danh sach 1 qua dai)
input bool InpBarsOpenChart = true;                                                                                                   // Anh chart: lich su nen co lo thi tu mo chart symbol (MT4 chi tai lich su khi chart mo)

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
int rv_InpSlippagePts;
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
bool g_dlStop = false;    // true = da cham gioi han: ngung vao lenh moi toi het ngay
uint g_dlEvalMs = 0;
uint g_dlCleanMs = 0;
int g_paramsRev = 0; // rev bo ghi de dang ap (0 = chua ap: dung input cua EA)

//+------------------------------------------------------------------+
//| LOC GIO NGUNG VAO LENH + LOC TIN MANH                            |
//| Chi chan VAO THEM lenh (tin hieu moi, thu lai, bu lenh); KHONG   |
//| dong/sua lenh dang mo. Ack: time_block | news_block (ket qua cuoi,|
//| khong phai loi tam thoi nen Server khong giao lai de bu).        |
//+------------------------------------------------------------------+
datetime g_manNews[];     // tin nhap tay (da parse, theo Nguon gio da chon)
string g_blockWhy = "";   // ly do dang chan (de ghi Comment/log)
bool g_remoteOff = false; // true = tai khoan nay dang bi TAT tu xa (Worker): Server khong giao tin hieu nao
string g_blockLast = "?"; // trang thai lan truoc (chi Print khi doi)

datetime FtNow() {
    if (rv_InpFilterTimeSource == TIME_SOURCE_UTC)
        return TimeGMT();
    if (rv_InpFilterTimeSource == TIME_SOURCE_SERVER)
        return TimeCurrent();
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
    int m = TimeHour(ft) * 60 + TimeMinute(ft);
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

string NewsBlockText() {
    if (!rv_InpUseNewsFilter)
        return "";
    string r = "";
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

string g_acks = ""; // "12:received,13:received" gui kem o ping ke tiep
ulong g_seen[64];   // id tin hieu da xu ly (tranh log lap khi Gateway giao lai truoc khi ack toi noi)
int g_seenN = 0;
uint g_nextPingMs = 0;
int g_fail = 0;
// Hoi nhanh (v0.7.0): nhip timer mili giay, viec moi giay chay theo g_nextSecMs. GetTickCount() quay vong 49 ngay: so bang (int)(a - b).
bool g_fastOn = false;   // timer mili giay da bat
uint g_nextSecMs = 0;    // lan chay viec moi giay ke tiep
uint g_nextFastMs = 0;   // lan hoi nhanh ke tiep
int g_fastFail = 0;      // so lan hoi nhanh loi lien tiep (gian nhip)
bool g_fastOff = false;  // Gateway cu (404): tam tat hoi nhanh
uint g_fastOffUntil = 0; // ... toi luc nay
string g_last = "chua co tin hieu";
// Nen cho anh chart (v0.9.0): giu toi da MOT cau tra loi cho gui (yeu cau moi nhat thang).
string g_barsAns = "";  // "id|tfPhut|t,o,h,l,c;..." hoac "id|err|ma"
long g_barsAnsId = 0;   // 0 = khong co cau tra loi cho gui
uint g_barsAnsAt = 0;   // luc tao (GetTickCount): qua 30 giay chua gui duoc thi bo
long g_barsSent[8];     // id da gui toi Gateway thanh cong (Server hoi lai cung id thi khong lam lai)
int g_barsSentN = 0;
datetime g_barsTc = 0;   // TimeCurrent() lan kiem truoc
uint g_barsTcMs = 0;     // GetTickCount() luc TimeCurrent() vua doi (co tick moi)
// v0.10.0: yeu cau nen dang cho lich su dong bo (MT4 tai lich su symbol/khung chua mo chart mat vai giay).
string g_barsReqLine = "";
long g_barsReqId = 0;
uint g_barsReqAt = 0;
// v0.10.0: symbol/khung da hoi nen: doc iTime moi 30 giay de terminal giu lich su luon moi (toi da 4).
string g_warmSym[4];
int g_warmMin[4];
int g_warmN = 0;
uint g_nextWarmMs = 0;
int g_pingN = 0; // dem nhip ping: cu moi 10 nhip gui kem cfg= (Setup cua EA)

//+------------------------------------------------------------------+
//+------------------------------------------------------------------+
void RvReset()
  {
    rv_InpLotPerOrder = InpLotPerOrder;
    rv_InpMaxTotalLots = InpMaxTotalLots;
    rv_InpMaxAgeSec = InpMaxAgeSec;
    rv_InpSlippagePts = InpSlippagePts;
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
    else if(k == "InpSlippagePts") rv_InpSlippagePts = RvI(v, 0, 1000);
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
    g_paramsRev = rev;
    g_pingN = 0; // gui cfg= moi ngay o nhip ping ke tiep de Server/Worker thay gia tri dang dung
    Print("OceanRelay: ap input tu xa rev=", rev, " (", cnt, " gia tri ghi de)");
  }

int OnInit() {
    RvReset();
    if (IsTesting()) {
        Print("OceanRelay: khong chay trong Strategy Tester.");
        return INIT_FAILED;
    }
    // Hoi nhanh: timer mili giay (su kien Timer khong don hang doi). Loi thi quay ve timer 1 giay.
    g_fastOn = false;
    if (InpFastPollMs > 0) {
        g_fastOn = EventSetMillisecondTimer((int)MathMax(50, MathMin(1000, InpFastPollMs)));
        if (!g_fastOn)
            Print("OceanRelay: EventSetMillisecondTimer that bai, dung nhip 1 giay");
    }
    if (!g_fastOn && !EventSetTimer(1)) {
        Print("OceanRelay: EventSetTimer that bai");
        return INIT_FAILED;
    }
    g_nextSecMs = GetTickCount();
    g_nextFastMs = GetTickCount();
    g_fastFail = 0;
    g_fastOff = false;
    ParseManualNews();
    // Tre ngau nhien 0-2 giay truoc ping dau de nhieu EA khong ban cung luc.
    g_nextPingMs = GetTickCount() + (uint)(MathRand() % 2000);
    Print("OceanRelay ", EA_VER, " san sang. Gateway=", InpGateway, InpAllowTrading ? " | DANH LENH: BAT" : " | DANH LENH: TAT (chi theo doi)",
          " | BREAKEVEN: ", BeLabel(), " | SL->TP1: ", T1Label(), " | BU LENH: ", MakeupLabel(), " | ", BlockLabel());
    if (InpAllowTrading && !TerminalInfoInteger(TERMINAL_TRADE_ALLOWED))
        Print("OceanRelay: CANH BAO - Algo Trading dang tat tren terminal.");
    return INIT_SUCCEEDED;
}

void OnDeinit(const int reason) {
    EventKillTimer();
    Comment("");
}

void OnTimer() {
    uint now = GetTickCount();
    // Timer co the chay moi 250 ms (hoi nhanh): viec moi giay van giu nhip 1 giay.
    if ((int)(now - g_nextSecMs) >= 0) {
        g_nextSecMs = now + 1000;
        EntryBlocked();    // moi giay: cap nhat trang thai loc gio/tin (log khi doi)
        CleanupPending();  // moi giay: huy lenh bu qua han (lop du phong ngoai han cua san)
        ManageBreakEven(); // moi giay, doc lap voi nhip ping Gateway
        ManageSlToTP1();   // moi giay: TP2 chot -> doi SL lenh TP3 ve TP1 (neu bat InpSLToTP1AfterTP2)
        BarsOffTick();     // moi giay: gio san (cho nen anh chart)
        BarsRetry();       // moi giay: yeu cau nen dang cho lich su dong bo + giu am lich su (v0.10.0)
        now = GetTickCount();
    }
    if ((int)(now - g_nextPingMs) < 0) {
        if (g_fastOn && g_fail == 0 && (!g_fastOff || (int)(now - g_fastOffUntil) >= 0) && (int)(now - g_nextFastMs) >= 0)
            FastPoll();
        return;
    }
    int gap = MathMax(1, InpPingSec) * 1000;
    // Gateway hong: gian nhip toi da 15 giay de khong spam.
    if (g_fail > 0)
        gap = MathMin(15000, gap * (1 + g_fail));
    g_nextPingMs = now + (uint)gap;
    Ping();
}

//+------------------------------------------------------------------+
//| Gom lenh dang mo: ticket,symbol,side,vol,open,sl,tp,profit;...  |
//+------------------------------------------------------------------+
string BuildPositions() {
    string s = "";
    int n = MathMin(OrdersTotal(), 50);
    for (int i = 0; i < n; i++) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
            continue;
        int ty = OrderType();
        if (ty != OP_BUY && ty != OP_SELL)
            continue;
        string side = (ty == OP_BUY) ? "buy" : "sell";
        string sym0 = OrderSymbol();
        int dg = (int)MarketInfo(sym0, MODE_DIGITS);
        string sym = sym0;
        StringReplace(sym, ",", "_");
        StringReplace(sym, ";", "_");
        s += StringFormat("%d,%s,%s,%.2f,%s,%s,%s,%.2f;", OrderTicket(), sym, side,
                          OrderLots(),
                          DoubleToString(OrderOpenPrice(), dg),
                          DoubleToString(OrderStopLoss(), dg),
                          DoubleToString(OrderTakeProfit(), dg),
                          OrderProfit());
    }
    return s;
}

//+------------------------------------------------------------------+
//| v0.8.0: lich su lenh da dong cho anh tong ket loi nhuan.         |
//| Lenh BUY/SELL dong trong ~26 gio qua (toi da 100):               |
//| ticket,symbol,side,vol,open,close,openUTC,closeUTC,profit,ea;    |
//| ea = 1 neu magic = InpMagic (lenh theo Indicator), 0 = lenh tay. |
//| profit = loi nhuan + swap + phi. Gio doi ve UTC.                 |
//+------------------------------------------------------------------+
int g_dealsN = 0;        // dem nhip ping: moi 15 nhip gui kem dl=
int g_lastPosCount = -1; // so lenh dang mo lan truoc: giam thi gui dl= ngay

int CountOpenTrades() {
    int c = 0;
    for (int i = OrdersTotal() - 1; i >= 0; i--) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
            continue;
        if (OrderType() == OP_BUY || OrderType() == OP_SELL)
            c++;
    }
    return c;
}

string BuildDeals() {
    string s = "";
    datetime from = TimeCurrent() - 26 * 3600;
    long off = (long)MathRound(((long)TimeCurrent() - (long)TimeGMT()) / 1800.0) * 1800;
    int total = OrdersHistoryTotal();
    int cnt = 0;
    for (int i = total - 1; i >= 0 && cnt < 100; i--) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_HISTORY))
            continue;
        int ty = OrderType();
        if (ty != OP_BUY && ty != OP_SELL)
            continue;
        datetime tc = OrderCloseTime();
        if (tc < from)
            continue;
        string sym0 = OrderSymbol();
        int dg = (int)MarketInfo(sym0, MODE_DIGITS);
        if (dg <= 0)
            dg = 5;
        string sym = sym0;
        StringReplace(sym, ",", "_");
        StringReplace(sym, ";", "_");
        long oUtc = (long)OrderOpenTime() - off;
        long cUtc = (long)tc - off;
        s += StringFormat("%d,%s,%s,%.2f,%s,%s,%s,%s,%.2f,%d;", OrderTicket(), sym, (ty == OP_BUY) ? "buy" : "sell", OrderLots(),
                          DoubleToString(OrderOpenPrice(), dg), DoubleToString(OrderClosePrice(), dg),
                          IntegerToString(oUtc), IntegerToString(cUtc), OrderProfit() + OrderSwap() + OrderCommission(),
                          (OrderMagicNumber() == InpMagic) ? 1 : 0);
        cnt++;
    }
    return s;
}

//+------------------------------------------------------------------+
void Ping() {
    string body = "";
    body += "login=" + (string)AccountInfoInteger(ACCOUNT_LOGIN) + "\n";
    body += "server=" + AccountInfoString(ACCOUNT_SERVER) + "\n";
    if (InpTerminalId != "")
        body += "tid=" + InpTerminalId + "\n";
    body += "bal=" + DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 2) + "\n";
    body += "eq=" + DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY), 2) + "\n";
    body += "mg=" + DoubleToString(AccountInfoDouble(ACCOUNT_MARGIN), 2) + "\n";
    body += "fm=" + DoubleToString(AccountInfoDouble(ACCOUNT_FREEMARGIN), 2) + "\n";
    body += "ver=" + EA_VER + "\n";
    body += "prev=" + IntegerToString(g_paramsRev) + "\n";
    // Canh bao suc khoe (Telegram): Algo Trading tat (chi bao khi EA dang duoc phep vao lenh) va mat ket noi may chu san.
    body += "algo=" + ((!InpAllowTrading || (TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) && MQLInfoInteger(MQL_TRADE_ALLOWED))) ? "1" : "0") + "\n";
    body += "conn=" + (TerminalInfoInteger(TERMINAL_CONNECTED) ? "1" : "0") + "\n";
    body += "pos=" + BuildPositions() + "\n";
    body += "ord=" + BuildOrders() + "\n";
    // Anh tong ket loi nhuan: tien te tai khoan + lenh da dong (moi 15 nhip, hoac ngay khi vua dong lenh).
    body += "cur=" + AccountCurrency() + "\n";
    int posNow = CountOpenTrades();
    if (g_dealsN % 15 == 0 || (g_lastPosCount >= 0 && posNow < g_lastPosCount))
        body += "dl=" + BuildDeals() + "\n";
    g_lastPosCount = posNow;
    g_dealsN++;
    if (g_pingN % 10 == 0)
        body += "cfg=" + BuildCfg() + "\n";
    g_pingN++;
    // v0.9.0: bao Gateway EA hieu dong C| (yeu cau nen), kem cau tra loi nen dang cho gui (neu co).
    body += "cap=bars,mt4\n";
    string barsKv = BarsKv();
    long sentBars = (barsKv != "") ? g_barsAnsId : 0;
    body += barsKv;
    body += "acks=" + g_acks + "\n";
    string sentAcks = g_acks;

    char data[], result[];
    string rh;
    int n = StringToCharArray(body, data, 0, WHOLE_ARRAY, CP_UTF8);
    if (n > 0)
        ArrayResize(data, n - 1); // bo ky tu NUL cuoi
    ResetLastError();
    int code = WebRequest("POST", InpGateway + "/v1/ping", "Content-Type: text/plain\r\n", InpTimeoutMs, data, result, rh);
    if (code != 200) {
        g_fail++;
        if (g_fail == 1 || g_fail % 20 == 0)
            Print("OceanRelay: Gateway loi, HTTP=", code, " err=", GetLastError(), " (kiem tra Allow WebRequest va Gateway)");
        UpdateComment(false);
        return;
    }
    g_fail = 0;
    // Gateway da nhan ack nay: bo khoi danh sach (chi bo phan da gui, giu phan phat sinh them).
    if (sentAcks != "" && StringFind(g_acks, sentAcks) == 0)
        g_acks = StringSubstr(g_acks, StringLen(sentAcks));
    if (StringLen(g_acks) > 0 && StringGetCharacter(g_acks, 0) == ',')
        g_acks = StringSubstr(g_acks, 1);
    BarsDelivered(sentBars);
    HandleResponse(CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8));
    UpdateComment(true);
}

//+------------------------------------------------------------------+
//| Hoi nhanh (v0.7.0): goi tin nhe /v1/poll, chi login/server/tid + |
//| ack. Gateway tra "OK\nF|0" (khong co gi moi, tra tu bo nho) hoac |
//| "OK\nF|1" + cac dong tin hieu nhu /v1/ping. Vi tri, lenh cho, so |
//| du van di bang ping day du moi InpPingSec giay.                  |
//+------------------------------------------------------------------+
void FastPoll() {
    string body = "";
    body += "login=" + (string)AccountInfoInteger(ACCOUNT_LOGIN) + "\n";
    body += "server=" + AccountInfoString(ACCOUNT_SERVER) + "\n";
    if (InpTerminalId != "")
        body += "tid=" + InpTerminalId + "\n";
    // v0.9.0: cau tra loi nen dang cho gui di kem lan hoi nhanh ke tiep (goi lon hon nen cho them thoi gian nhu ping day du).
    string barsKv = BarsKv();
    long sentBars = (barsKv != "") ? g_barsAnsId : 0;
    body += barsKv;
    body += "acks=" + g_acks + "\n";
    string sentAcks = g_acks;
    int tmo = (sentBars != 0) ? (int)MathMax(InpFastTimeoutMs, InpTimeoutMs) : InpFastTimeoutMs;

    char data[], result[];
    string rh;
    int n = StringToCharArray(body, data, 0, WHOLE_ARRAY, CP_UTF8);
    if (n > 0)
        ArrayResize(data, n - 1); // bo ky tu NUL cuoi
    ResetLastError();
    int code = WebRequest("POST", InpGateway + "/v1/poll", "Content-Type: text/plain\r\n", tmo, data, result, rh);
    uint now = GetTickCount();
    if (code == 404) {
        // Gateway doi cu chua co /v1/poll: dung nhip ping cu, 5 phut sau thu lai (Gateway co the vua duoc cap nhat).
        if (!g_fastOff)
            Print("OceanRelay: Gateway chua ho tro hoi nhanh (/v1/poll), dung nhip ping ", MathMax(1, InpPingSec), " giay");
        g_fastOff = true;
        g_fastOffUntil = now + 300000;
        return;
    }
    if (code != 200) {
        // Loi/het thoi gian: gian nhip hoi nhanh (toi da 5 giay); ping day du van chay va bao loi nhu cu.
        g_fastFail++;
        g_nextFastMs = now + (uint)MathMin(5000, (int)MathMax(50, InpFastPollMs) * (1 << (int)MathMin(g_fastFail, 5)));
        return;
    }
    if (g_fastFail >= 3 || g_fastOff)
        Print("OceanRelay: hoi nhanh hoat dong (moi ", MathMax(50, MathMin(1000, InpFastPollMs)), " ms)");
    g_fastFail = 0;
    g_fastOff = false;
    g_nextFastMs = now;
    if (sentAcks != "" && StringFind(g_acks, sentAcks) == 0)
        g_acks = StringSubstr(g_acks, StringLen(sentAcks));
    if (StringLen(g_acks) > 0 && StringGetCharacter(g_acks, 0) == ',')
        g_acks = StringSubstr(g_acks, 1);
    BarsDelivered(sentBars);
    string text = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
    // "F|1" = Gateway vua hoi Server: noi dung day du nhu /v1/ping (ke ca trang thai tat tu xa R|0). "F|0" = khong co gi moi.
    if (StringFind(text, "OK\nF|1") == 0) {
        HandleResponse(text);
        UpdateComment(true);
    }
}

//+------------------------------------------------------------------+
//| v0.9.0: NEN CHO ANH CHART. Gateway gui dong C|id|SYMBOL|TF|N     |
//| (Server can nen de ve anh chart cho tin hieu Entry). EA tra o lan|
//| hoi KE TIEP (hoi nhanh hoac ping day du) bang khoa bars=:        |
//|  id|tfPhut|t,o,h,l,c;t,o,h,l,c;...  nen cu truoc, nen dang chay  |
//|  o cuoi, t = gio mo nen UTC (giay), gia theo so le cua symbol;   |
//|  loi: id|err|ma (no_symbol | no_data | bad_tf).                  |
//| MT4 chi co M1, M5, M15, M30, H1, H4, D1, W1: khung khac (VD M3)  |
//| lay khung lon nhat chia het, so nen x (khung muon / khung dung), |
//| toi da 1000; Server tu gop. Gui loi thi gui lai toi da 30 giay.  |
//+------------------------------------------------------------------+
// "M3" -> 3, "H4" -> 240, "D1"/"1D"/"D" -> 1440, "W1"/"1W" -> 10080, "MN1" -> 43200, "15" -> 15. 0 = khong hieu.
int BarsTfMinutes(string tf) {
    string s = tf;
    StringToUpper(s);
    int len = StringLen(s);
    if (len == 0 || len > 8)
        return 0;
    if (StringFind(s, "MN") == 0)
        return 43200;
    ushort c0 = StringGetCharacter(s, 0);
    ushort cl = StringGetCharacter(s, len - 1);
    string num = s;
    int mult = 1;
    if (c0 == 'M' || c0 == 'H' || c0 == 'D' || c0 == 'W') {
        num = StringSubstr(s, 1);
        if (c0 == 'H')
            mult = 60;
        else if (c0 == 'D')
            mult = 1440;
        else if (c0 == 'W')
            mult = 10080;
    } else if (cl == 'H' || cl == 'D' || cl == 'W') { // kieu TradingView: 4H, 1D, 1W
        num = StringSubstr(s, 0, len - 1);
        if (cl == 'H')
            mult = 60;
        else if (cl == 'D')
            mult = 1440;
        else
            mult = 10080;
    }
    if (num == "")
        num = "1"; // "D", "W"
    int nl = StringLen(num);
    if (nl > 5)
        return 0;
    for (int i = 0; i < nl; i++) {
        ushort c = StringGetCharacter(num, i);
        if (c < '0' || c > '9')
            return 0;
    }
    long v = StringToInteger(num) * mult;
    if (v <= 0 || v > 43200)
        return 0;
    return (int)v;
}

// Khung MT4 theo so phut (chi goi voi gia tri co trong danh sach cua BuildBars).
ENUM_TIMEFRAMES BarsPeriod(int m) {
    switch (m) {
    case 5:
        return PERIOD_M5;
    case 15:
        return PERIOD_M15;
    case 30:
        return PERIOD_M30;
    case 60:
        return PERIOD_H1;
    case 240:
        return PERIOD_H4;
    case 1440:
        return PERIOD_D1;
    case 10080:
        return PERIOD_W1;
    }
    return PERIOD_M1;
}

// Gio san "bay gio": MT4 khong co TimeTradeServer; TimeCurrent() la gio tick cuoi (dung yen khi khong co gia), nen cong them
// thoi gian tu luc TimeCurrent() doi lan cuoi (GetTickCount, do moi giay trong OnTimer).
void BarsOffTick() {
    datetime tc = TimeCurrent();
    if (tc != g_barsTc) {
        g_barsTc = tc;
        g_barsTcMs = GetTickCount();
    }
}

datetime BarsBrokerNow() {
    datetime tc = TimeCurrent();
    if (g_barsTcMs == 0 || tc != g_barsTc)
        return tc;
    return g_barsTc + (datetime)((GetTickCount() - g_barsTcMs) / 1000);
}

// Do lech gio san - UTC, lam tron 30 phut (dong ho VPS lech toi 15 phut van dung). TimeGMT tinh tu dong ho may VPS (co DST).
long BarsUtcOffset() {
    return (long)MathRound(((long)BarsBrokerNow() - (long)TimeGMT()) / 1800.0) * 1800;
}

// Khung MT4 dung de lay nen cho khung muon (khung lon nhat chia het).
int BarsUseMin(int wantMin) {
    int mins[] = {10080, 1440, 240, 60, 30, 15, 5, 1};
    for (int i = 0; i < ArraySize(mins); i++)
        if (wantMin % mins[i] == 0)
            return mins[i];
    return 1;
}

// Giu am lich su symbol/khung (v0.10.0): them vao danh sach, doc iTime moi 30 giay.
void BarsWarmAdd(string sym, int useMin) {
    for (int i = 0; i < g_warmN; i++)
        if (g_warmSym[i] == sym && g_warmMin[i] == useMin)
            return;
    if (g_warmN < 4)
        g_warmN++;
    for (int k = g_warmN - 1; k > 0; k--) {
        g_warmSym[k] = g_warmSym[k - 1];
        g_warmMin[k] = g_warmMin[k - 1];
    }
    g_warmSym[0] = sym;
    g_warmMin[0] = useMin;
}

// Tu tin hieu Entry (S|): giu am symbol + khung cua tin hieu de lan hoi nen sau da co lich su moi.
void BarsWarmSignal(string want, string tf) {
    int wantMin = BarsTfMinutes(tf);
    if (wantMin <= 0)
        return;
    string sym = ResolveSymbol(want);
    if (sym == "")
        return;
    BarsWarmAdd(sym, BarsUseMin(wantMin));
}

void BarsWarmTick() {
    uint now = GetTickCount();
    if (g_warmN == 0 || (int)(now - g_nextWarmMs) < 0)
        return;
    g_nextWarmMs = now + 30000;
    for (int i = 0; i < g_warmN; i++)
        iTime(g_warmSym[i], BarsPeriod(g_warmMin[i]), 0);
}

// Khoang thieu nen [fromUtc, toUtc) co phai luc thi truong nghi (giong isMarketBreak cua Server): cuoi tuan (thu Sau 20:00 UTC -> thu Hai
// 00:00 UTC), nghi hang ngay quanh 17:00 New York (trong 20:30-23:30 UTC, toi da 2,5 gio), le 25/12 va 1/1.
bool BarsIsBreak(long fromUtc, long toUtc) {
    if (toUtc <= fromUtc)
        return true;
    long sod = (fromUtc / 86400) * 86400;
    int dow = TimeDayOfWeek((datetime)fromUtc);
    int add = (8 - dow) % 7;
    if (add == 0)
        add = 7;
    long monday = sod + (long)add * 86400;
    long friEve = monday - 3 * 86400 - 4 * 3600;
    if (fromUtc >= friEve && toUtc <= monday)
        return true;
    int mon = TimeMonth((datetime)fromUtc);
    int day = TimeDay((datetime)fromUtc);
    int hh = TimeHour((datetime)fromUtc);
    if ((mon == 12 && (day == 25 || (day == 24 && hh >= 20))) || (mon == 1 && day == 1) || (mon == 12 && day == 31 && hh >= 20))
        if (toUtc - fromUtc <= 2 * 86400)
            return true;
    if (toUtc - fromUtc <= 9000) {
        long a = fromUtc - sod;
        long b = toUtc - sod;
        if (a >= 73800 && b <= 84600)
            return true;
    }
    return false;
}

// Lich su co lo (thieu > 1 nen giua chung, khong phai luc thi truong nghi) trong cac nen r[] (gio san, tru off ra UTC).
bool BarsHasHole(MqlRates &r[], int got, int useMin, long off) {
    if (useMin >= 240)
        return false;
    long span = (long)useMin * 60;
    for (int k = 1; k < got; k++) {
        long a = (long)r[k - 1].time;
        long b = (long)r[k].time;
        long missing = (b - a) / span - 1;
        if (missing > 1 && !BarsIsBreak(a + span - off, b - off))
            return true;
    }
    return false;
}

// Lich su co lo: mo chart symbol/khung do (moi cap mot lan) de MT4 tai doan thieu va giu lich su luon moi.
string g_openedCharts = "";
void BarsOpenChart(string sym, int useMin) {
    if (!InpBarsOpenChart)
        return;
    ENUM_TIMEFRAMES per = BarsPeriod(useMin);
    string key = sym + "/" + IntegerToString(useMin) + ";";
    if (StringFind(g_openedCharts, key) >= 0)
        return;
    long id = ChartFirst();
    while (id >= 0) {
        if (ChartSymbol(id) == sym && ChartPeriod(id) == per) {
            g_openedCharts += key;
            return;
        }
        id = ChartNext(id);
    }
    long nid = ChartOpen(sym, per);
    g_openedCharts += key;
    Print("OceanRelay anh chart: lich su ", sym, " M", useMin, " co lo, da mo chart de MT4 tai lich su (id ", nid, ")");
}

// Tra "tfPhut|t,o,h,l,c;...;@,off,bnow,gmt,tick,sync" hoac "err|ma". synced = lich su da dong bo (nen cuoi chua tick cuoi).
// Dong @ co 6 truong: Gateway doi cu bo qua nhu dong nen hong.
string BuildBars(string want, string tf, int n, bool &synced) {
    synced = false;
    int wantMin = BarsTfMinutes(tf);
    if (wantMin <= 0)
        return "err|bad_tf";
    int useMin = BarsUseMin(wantMin);
    string sym = ResolveSymbol(want);
    if (sym == "" || !SymbolSelect(sym, true))
        return "err|no_symbol";
    BarsWarmAdd(sym, useMin);
    long want2 = (long)n * (wantMin / useMin);
    int cnt = (int)((want2 > 1000) ? 1000 : want2);
    if (cnt < 1)
        cnt = 1;
    // Lich su symbol/khung khong mo chart: lan doc dau bao 4066 va du lieu CU cho toi khi tai xong.
    RefreshRates();
    ResetLastError();
    datetime t0 = iTime(sym, BarsPeriod(useMin), 0);
    int e = GetLastError();
    MqlRates r[];
    ArraySetAsSeries(r, false); // r[0] = nen cu nhat
    ResetLastError();
    int got = CopyRates(sym, BarsPeriod(useMin), 0, cnt, r);
    if (got <= 0)
        return "err|no_data"; // lich su chua tai xong: lan hoi sau (id moi) se co
    if (GetLastError() == ERR_HISTORY_WILL_UPDATED)
        e = ERR_HISTORY_WILL_UPDATED;
    int dg = (int)MarketInfo(sym, MODE_DIGITS);
    if (dg < 0 || dg > 8)
        dg = 5;
    datetime tick = (datetime)MarketInfo(sym, MODE_TIME);
    datetime lastT = r[got - 1].time;
    synced = (e != ERR_HISTORY_WILL_UPDATED) && t0 == lastT && tick > 0 && lastT <= tick && tick < lastT + useMin * 60;
    datetime bnow = BarsBrokerNow();
    datetime gmt = TimeGMT();
    long off = (long)MathRound(((long)bnow - (long)gmt) / 1800.0) * 1800;
    // Lich su co lo: KHONG tu ket luan (Server kiem lo theo lich nghi cua thi truong); chi mo chart de MT4 tai doan thieu.
    if (BarsHasHole(r, got, useMin, off))
        BarsOpenChart(sym, useMin);
    string txt = IntegerToString(useMin) + "|";
    string chunk = "";
    for (int k = 0; k < got; k++) {
        StringAdd(chunk, IntegerToString((long)r[k].time - off) + "," + DoubleToString(r[k].open, dg) + "," + DoubleToString(r[k].high, dg) + "," +
                             DoubleToString(r[k].low, dg) + "," + DoubleToString(r[k].close, dg) + ";");
        // Ghep theo khoi 50 nen: tranh chep lai ca chuoi dai o moi nen.
        if ((k + 1) % 50 == 0) {
            StringAdd(txt, chunk);
            chunk = "";
        }
    }
    StringAdd(txt, chunk);
    StringAdd(txt, "@," + IntegerToString(off) + "," + IntegerToString((long)bnow) + "," + IntegerToString((long)gmt) + "," + IntegerToString((long)tick) + "," + (synced ? "1" : "0"));
    return txt;
}

bool BarsWasSent(long id) {
    for (int i = 0; i < g_barsSentN; i++)
        if (g_barsSent[i] == id)
            return true;
    return false;
}

// Dong "C|id|SYMBOL|TF|N": tinh nen, gui o lan hoi ke tiep. Lich su chua dong bo thi thu lai moi giay (OnTimer, BarsRetry) toi 4 giay
// roi gui ban dang co (dong @ bao chua dong bo: Server khong ve nen sai, xin lai id moi). Yeu cau moi thay yeu cau cu.
void OnBarsRequest(string line) {
    string f[];
    if (StringSplit(line, '|', f) < 5)
        return;
    long id = StringToInteger(f[1]);
    if (id <= 0 || id == g_barsAnsId || id == g_barsReqId || BarsWasSent(id))
        return; // dang cho dong bo / cho gui / da gui: khong lam lai
    g_barsReqLine = line;
    g_barsReqId = id;
    g_barsReqAt = GetTickCount();
    BarsTry(false);
}

// Dung cau tra loi cho yeu cau dang cho. force = het gio cho dong bo.
void BarsTry(bool force) {
    if (g_barsReqId == 0)
        return;
    string f[];
    if (StringSplit(g_barsReqLine, '|', f) < 5) {
        g_barsReqId = 0;
        return;
    }
    int n = (int)StringToInteger(f[4]);
    if (n < 1)
        n = 1;
    if (n > 300)
        n = 300;
    bool synced = false;
    string ans = BuildBars(f[2], f[3], n, synced);
    if (!synced && !force && StringFind(ans, "err|") != 0)
        return; // cho terminal tai xong lich su
    g_barsAns = IntegerToString(g_barsReqId) + "|" + ans;
    g_barsAnsId = g_barsReqId;
    g_barsAnsAt = GetTickCount();
    g_barsReqId = 0;
    g_barsReqLine = "";
}

// Moi giay (OnTimer): thu lai yeu cau dang cho dong bo; giu am lich su cac symbol da hoi.
void BarsRetry() {
    if (g_barsReqId != 0)
        BarsTry((int)(GetTickCount() - g_barsReqAt) >= 4000);
    BarsWarmTick();
}

// "bars=...\n" cho goi tin sap gui ("" = khong co / da qua 30 giay thi bo).
string BarsKv() {
    if (g_barsAnsId == 0)
        return "";
    if ((int)(GetTickCount() - g_barsAnsAt) > 30000) {
        g_barsAns = "";
        g_barsAnsId = 0;
        return "";
    }
    return "bars=" + g_barsAns + "\n";
}

// Gateway tra 200 cho goi tin co bars= (Gateway chi tra 200 khi Server da nhan): bo cau tra loi, nho id.
void BarsDelivered(long sentId) {
    if (sentId == 0)
        return;
    if (g_barsSentN < 8)
        g_barsSent[g_barsSentN++] = sentId;
    else {
        for (int i = 1; i < 8; i++)
            g_barsSent[i - 1] = g_barsSent[i];
        g_barsSent[7] = sentId;
    }
    if (g_barsAnsId == sentId) {
        g_barsAns = "";
        g_barsAnsId = 0;
    }
}

//+------------------------------------------------------------------+
bool Seen(ulong id) {
    for (int i = 0; i < g_seenN; i++)
        if (g_seen[i] == id)
            return true;
    return false;
}
void Remember(ulong id) {
    if (g_seenN < 64) {
        g_seen[g_seenN++] = id;
        return;
    }
    for (int i = 1; i < 64; i++)
        g_seen[i - 1] = g_seen[i];
    g_seen[63] = id;
}
void AddAck(ulong id, string result) {
    if (g_acks != "")
        g_acks += ",";
    g_acks += (string)id + ":" + result;
}

//+------------------------------------------------------------------+
//| Id tin hieu da xu ly: ghi vao Global Variable TRUOC khi goi san, |
//| nen EA khoi dong lai / Gateway giao lai deu khong mo lenh lan 2. |
//+------------------------------------------------------------------+
string GvName(ulong id) {
    return "OCEAN_" + (string)AccountInfoInteger(ACCOUNT_LOGIN) + "_" + (string)id;
}
bool Done(ulong id) {
    return GlobalVariableCheck(GvName(id));
}
void MarkDone(ulong id) {
    GlobalVariableSet(GvName(id), (double)TimeCurrent());
}

//+------------------------------------------------------------------+
//| Dong tin hieu:                                                   |
//|  S|id|side|symbol|tf|entry|sl|tp1|tp2|tp3|ageSec                 |
//|  U|id|side|status|symbol|tf|entry|sl|tp|ageSec                   |
//| Ket qua ack: opened:N | pending:N | opened:D+pending:P |         |
//|  partial:D/N_<ly do> | trading_off | too_old | price_dev |        |
//|  bad_levels | bad_stops | no_symbol | max_lots | failed:<ma>      |
//+------------------------------------------------------------------+
void HandleResponse(string text) {
    string lines[];
    int nl = StringSplit(text, '\n', lines);
    g_remoteOff = false;
    for (int i = 1; i < nl; i++) // dong 0 la "OK"
    {
        // Dong "R|0" = tai khoan bi TAT tu xa (Server da chan tin hieu; EA chi hien trang thai). Khong co dong nay = dang BAT.
        if (StringFind(lines[i], "R|0") == 0) {
            g_remoteOff = true;
            continue;
        }
        // Dong "P|rev=N;khoa=gia tri;..." = bo input ghi de tu xa (Gateway da kiem). Chi co 2 truong nen EA cu bo qua.
        if (StringFind(lines[i], "P|") == 0) {
            ApplyRemoteParams(StringSubstr(lines[i], 2));
            continue;
        }
        // Dong "C|id|SYMBOL|TF|N" (v0.9.0) = Server can nen cho anh chart. Doc TRUOC bo doc tin hieu ben duoi (khong ack, khong nho id).
        if (StringFind(lines[i], "C|") == 0) {
            OnBarsRequest(lines[i]);
            continue;
        }
        string f[];
        int nf = StringSplit(lines[i], '|', f);
        if (nf < 3)
            continue;
        ulong id = (ulong)StringToInteger(f[1]);
        if (id == 0)
            continue;
        if (Seen(id) || Done(id)) {
            // Server giao LAI tin hieu con do (ack cu: partial/loi tam thoi) de EA bu lenh. Chi lam khi: bat bu lenh, tin hieu da duoc
            // EA nay danh dau, va chua ket thuc han (ket qua cuoi khong con thieu).
            string r0 = "received";
            if (f[0] == "S" && nf >= 11 && MakeupOn() && Done(id) && !IsFinal(id))
                r0 = MakeupRedeliver(id, f[2], f[3], StringToDouble(f[5]), StringToDouble(f[6]),
                                     StringToDouble(f[7]), StringToDouble(f[8]), StringToDouble(f[9]), (int)StringToInteger(f[10]));
            AddAck(id, r0);
            continue;
        }
        Remember(id);
        string res = "received";
        if (f[0] == "S" && nf >= 11)
            res = OnEntrySignal(id, f[2], f[3], f[4], StringToDouble(f[5]), StringToDouble(f[6]),
                                StringToDouble(f[7]), StringToDouble(f[8]), StringToDouble(f[9]), (int)StringToInteger(f[10]));
        else if (f[0] == "U" && nf >= 10)
            OnUpdateSignal(id, f[2], f[3], f[4], f[5], StringToDouble(f[6]), StringToDouble(f[7]), StringToDouble(f[8]));
        AddAck(id, res);
    }
}

double TotalOpenLots() {
    double t = 0;
    for (int i = 0; i < OrdersTotal(); i++) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
            continue;
        int ty = OrderType();
        if (ty != OP_BUY && ty != OP_SELL)
            continue;
        if (OrderMagicNumber() == InpMagic)
            t += OrderLots();
    }
    return t;
}

double NormVol(string sym, double v) {
    double mn = MarketInfo(sym, MODE_MINLOT), mx = MarketInfo(sym, MODE_MAXLOT), st = MarketInfo(sym, MODE_LOTSTEP);
    if (st <= 0)
        st = 0.01;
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
int g_symN = 0;

string ResolveSymbol(string want) {
    for (int i = 0; i < g_symN; i++)
        if (g_symKey[i] == want)
            return g_symVal[i];
    string found = "";
    if (SymbolSelect(want, true))
        found = want;
    else if (InpAutoSymbol) {
        string up = want;
        StringToUpper(up);
        int wl = StringLen(up), total = SymbolsTotal(false), bestLen = 1000, ties = 0;
        for (int i = 0; i < total; i++) {
            string nm = SymbolName(i, false), u = nm;
            StringToUpper(u);
            int l = StringLen(u);
            if (l <= wl || l > wl + 4 || StringFind(u, up) != 0)
                continue;
            if (l < bestLen) {
                bestLen = l;
                found = nm;
                ties = 1;
            } else if (l == bestLen)
                ties++;
        }
        if (ties > 1) {
            Print("OceanRelay: ten symbol ", want, " mo ho o san nay (nhieu ten gan giong) -> khong danh, dat OCEAN_SYMBOL_MAP o Gateway");
            found = "";
        } else if (found != "" && !SymbolSelect(found, true))
            found = "";
        if (found != "")
            Print("OceanRelay: tu dong ghep ", want, " -> ", found);
    }
    if (g_symN < 16) {
        g_symKey[g_symN] = want;
        g_symVal[g_symN] = found;
        g_symN++;
    }
    return found;
}

//+------------------------------------------------------------------+
//| So thu tu lenh THEO NGAY (comment: <InpComment>#<so>/TPn).       |
//| Moi ngay (gio server) bat dau lai tu 1, khong dem vo han theo id |
//| tin hieu cua Server. Bo dem luu o Global Variable                |
//| OCEANSEQ_<login> = yyyymmdd*10000 + so, nen khoi dong lai EA van |
//| dem tiep dung. Id tin hieu that van dung de chong mo lenh lap.   |
//+------------------------------------------------------------------+
int DayOf(datetime t) {
    return TimeYear(t) * 10000 + TimeMonth(t) * 100 + TimeDay(t);
}

string SeqGv() {
    return "OCEANSEQ_" + (string)AccountInfoInteger(ACCOUNT_LOGIN);
}

int NextSeq(int& day) {
    day = DayOf(TimeCurrent());
    double v = GlobalVariableCheck(SeqGv()) ? GlobalVariableGet(SeqGv()) : 0.0;
    int vd = (int)MathFloor(v / 10000.0);
    int n = (vd == day) ? (int)MathRound(v - (double)vd * 10000.0) : 0;
    n = (n >= 9999) ? 1 : n + 1;
    GlobalVariableSet(SeqGv(), (double)day * 10000.0 + (double)n);
    return n;
}

//+------------------------------------------------------------------+
//| BU LENH (MAKEUP)                                                 |
//| Chan TP1/2/3 con thieu (loi san/terminal, gia di xa Entry, tin   |
//| hieu den tre) thi DAT LENH CHO tai Entry:                        |
//|   MUA : Entry < Ask -> Buy Limit ; Entry > Ask -> Buy Stop       |
//|   BAN : Entry > Bid -> Sell Limit; Entry < Bid -> Sell Stop      |
//| (gia dang trong sai so InpMaxDevPoints cua Entry thi vao thi     |
//| truong nhu thuong). Lenh cho cung SL/TP/comment cua chan do, tu  |
//| huy sau N giay ke tu luc tin hieu phat ra. Moi chan duoc kiem    |
//| tra truoc (vi the, lenh cho, lich su 1 gio) nen khong mo lap.    |
//| Server giao LAI tin hieu con do (kiem tra ack); tin hieu do EA   |
//| doi cu xu ly (khong co so thu tu luu) thi bo qua khi nang cap.   |
//+------------------------------------------------------------------+
bool MakeupOn() {
    return InpAllowTrading && rv_InpMakeupEnable;
}
int MakeupSec() {
    return MathMax(30, MathMin(1800, rv_InpMakeupExpirySec));
}
string MakeupLabel() {
    if (!rv_InpMakeupEnable)
        return "TAT";
    return (InpAllowTrading ? "BAT" : "BAT (nhung DANH LENH dang TAT)") + " (Limit/Stop, het han " + IntegerToString(MakeupSec()) + "s)";
}

string LoginStr() {
    return (string)AccountInfoInteger(ACCOUNT_LOGIN);
}
string IdGv(ulong id) {
    return "OCEANID_" + LoginStr() + "_" + (string)id;
} // = yyyymmdd*10000 + so thu tu lenh cua tin hieu
string FinGv(ulong id) {
    return "OCEANFIN_" + LoginStr() + "_" + (string)id;
} // tin hieu da xong han (khong con thieu)
string PxGv(ulong ticket) {
    return "OCEANPX_" + LoginStr() + "_" + (string)ticket;
} // gio server het han cua lenh cho
bool IsFinal(ulong id) {
    return GlobalVariableCheck(FinGv(id));
}

bool LookupSeq(ulong id, int& seq, int& day) {
    if (!GlobalVariableCheck(IdGv(id)))
        return false;
    double v = GlobalVariableGet(IdGv(id));
    day = (int)MathFloor(v / 10000.0);
    seq = (int)MathRound(v - (double)day * 10000.0);
    return seq > 0;
}

// Loi giao dich tam thoi (phai khop TRANSIENT_RC o src/shared/makeup.ts): 4 server ban, 6 mat ket noi, 8 qua nhieu yeu cau, 128 timeout,
// 135 gia doi, 136 off quotes, 137 broker ban, 138 requote, 141 qua nhieu yeu cau, 146 trade context ban.
bool IsTransientErr(int e) {
    return e == 4 || e == 6 || e == 8 || e == 128 || e == 135 || e == 136 || e == 137 || e == 138 || e == 141 || e == 146;
}
bool TransientReasonText(string r) {
    if (r == "no_connection" || r == "retry_timeout" || r == "no_quote")
        return true;
    if (StringFind(r, "failed:") == 0 || StringFind(r, "failed_") == 0)
        return IsTransientErr((int)StringToInteger(StringSubstr(r, 7)));
    return false;
}
// Ket qua ack co nghia "con thieu chan vi loi tam thoi" (Server se giao lai)? Phai khop isIncompleteResult o src/shared/makeup.ts.
bool EaIncomplete(string res) {
    if (StringFind(res, "retry:") == 0)
        return true;
    if (StringFind(res, "partial:") == 0) {
        int u = StringFind(res, "_");
        return u > 0 && TransientReasonText(StringSubstr(res, u + 1));
    }
    return TransientReasonText(res);
}
void MarkFinal(ulong id, string res) {
    if (!EaIncomplete(res))
        GlobalVariableSet(FinGv(id), (double)TimeCurrent());
}

bool IsPendingOp(int ty) {
    return ty == OP_BUYLIMIT || ty == OP_SELLLIMIT || ty == OP_BUYSTOP || ty == OP_SELLSTOP;
}

double TotalPendingLots() {
    double t = 0;
    for (int i = 0; i < OrdersTotal(); i++) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
            continue;
        if (OrderMagicNumber() != InpMagic || !IsPendingOp(OrderType()))
            continue;
        t += OrderLots();
    }
    return t;
}
// Lenh cho cung tinh vao han muc InpMaxTotalLots vi chung se thanh vi the khi khop.
double TotalExposureLots() {
    return TotalOpenLots() + TotalPendingLots();
}

// Trang thai chan TPn cua tin hieu (seq, day): 0 = chua co; 1 = da vao san (dang mo, hoac vua mo/dong trong 1 gio qua); 2 = dang co lenh CHO.
int LegState(int seq, int day, int tpn) {
    string want = StringFormat("%s#%d/TP%d", InpComment, seq, tpn);
    for (int i = OrdersTotal() - 1; i >= 0; i--) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
            continue;
        if (OrderMagicNumber() != InpMagic)
            continue;
        if (StringFind(OrderComment(), want) != 0)
            continue;
        if (DayOf(OrderOpenTime()) != day)
            continue;
        int ty = OrderType();
        return (ty == OP_BUY || ty == OP_SELL) ? 1 : 2;
    }
    datetime from = TimeCurrent() - 3600;
    for (int i = OrdersHistoryTotal() - 1; i >= 0; i--) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_HISTORY))
            continue;
        if (OrderMagicNumber() != InpMagic)
            continue;
        int ty = OrderType();
        if (ty != OP_BUY && ty != OP_SELL)
            continue;
        if (OrderOpenTime() < from)
            continue;
        if (StringFind(OrderComment(), want) != 0)
            continue;
        if (DayOf(OrderOpenTime()) != day)
            continue;
        return 1;
    }
    return 0;
}

// Co lenh cho (Limit/Stop) cua nhom (seq, day) voi so TP <= upTo khong? (BreakEven chua toi luc khi con chan thap hon dang cho khop.)
bool HasPendingLeg(int seq, int day, int upTo) {
    for (int i = OrdersTotal() - 1; i >= 0; i--) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
            continue;
        if (OrderMagicNumber() != InpMagic || !IsPendingOp(OrderType()))
            continue;
        int ps = 0, tpn = 0;
        if (!ParseComment(OrderComment(), ps, tpn))
            continue;
        if (ps == seq && tpn <= upTo && DayOf(OrderOpenTime()) == day)
            return true;
    }
    return false;
}

// Dat 1 lenh cho tai Entry. true = da dat (ghi gio het han vao Global Variable). err = ma loi khi that bai.
bool PlacePending(string sym, bool buy, double lot, double entry, double sl, double tp, string cm, datetime expAt, double px, int& err) {
    int dg = (int)MarketInfo(sym, MODE_DIGITS);
    double en = NormalizeDouble(entry, dg);
    int cmd;
    if (buy)
        cmd = (en < px) ? OP_BUYLIMIT : OP_BUYSTOP;
    else
        cmd = (en > px) ? OP_SELLLIMIT : OP_SELLSTOP;
    for (int pass = 0; pass < 2; pass++) {
        datetime ex = (pass == 0) ? expAt : 0; // lan 2: san khong cho dat han lenh (147) thi dat khong han, EA tu huy (CleanupPending)
        ResetLastError();
        int tk = OrderSend(sym, cmd, lot, en, 0, NormalizeDouble(sl, dg), NormalizeDouble(tp, dg), cm, InpMagic, ex, clrNONE);
        if (tk > 0) {
            GlobalVariableSet(PxGv((ulong)tk), (double)expAt);
            return true;
        }
        err = GetLastError();
        if (!(pass == 0 && err == 147))
            break;
    }
    return false;
}

// Bu cac chan con thieu cua mot tin hieu da duoc danh dau (seq, day). Chan da co vi the/lenh cho thi bo qua (khong mo lap).
// why0 = ly do ban dau (neu khong dat/bu duoc chan nao thi ack = ly do nay). Tra ve chuoi ack:
//   opened:N | pending:P | opened:D+pending:P | partial:(D+P)/N_<ly do> | <ly do>
string MakeupLegs(ulong id, int seq, int day, bool buy, string sym, double entry, double sl,
                  double tp1, double tp2, double tp3, double lot, datetime recv, string why0) {
    int n = rv_InpTP3Only ? 1 : 3;
    double tps[3];
    tps[0] = tp1;
    tps[1] = tp2;
    tps[2] = tp3;
    string why = why0;
    int d = 0, p = 0;
    bool stop = false;

    double ask = MarketInfo(sym, MODE_ASK), bid = MarketInfo(sym, MODE_BID), pt = MarketInfo(sym, MODE_POINT);
    int dg = (int)MarketInfo(sym, MODE_DIGITS);
    double px = buy ? ask : bid;
    double minDist = MarketInfo(sym, MODE_STOPLEVEL) * pt;
    double tol = InpMaxDevPoints > 0 ? InpMaxDevPoints * pt : 0.0;
    bool canTrade = true;
    string blk = EntryBlocked(); // khong dat lenh bu trong khung ngung / gan tin
    if (!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED)) {
        why = "trading_off";
        stop = true;
    } else if (blk != "") {
        why = blk;
        stop = true;
        Print("OceanRelay: bu lenh #", id, " bi chan - ", g_blockWhy);
    } else if (!TerminalInfoInteger(TERMINAL_CONNECTED)) {
        why = "no_connection";
        canTrade = false;
    } else if (ask <= 0 || bid <= 0 || pt <= 0) {
        why = "no_quote";
        canTrade = false;
    } else if ((int)(recv + MakeupSec() - TimeCurrent()) < 5) {
        why = "makeup_expired";
        stop = true;
        Print("OceanRelay: bu lenh #", id, " het cua so ", MakeupSec(), "s");
    } else if (buy ? (px <= sl) : (px >= sl)) {
        why = "bad_levels"; // gia da cham/vuot SL cua tin hieu: tin hieu vo hieu
        stop = true;
        Print("OceanRelay: bu lenh #", id, " gia da toi SL -> khong dat");
    }

    for (int k = 0; k < n; k++) {
        int tpn = rv_InpTP3Only ? 3 : k + 1;
        int st = LegState(seq, day, tpn);
        if (st == 1) {
            d++;
            continue;
        }
        if (st == 2) {
            p++;
            continue;
        }
        if (stop || !canTrade)
            continue; // chan thieu: giu ly do da ghi o tren
        if (TotalExposureLots() + lot > rv_InpMaxTotalLots + 1e-9) {
            why = "max_lots";
            stop = true;
            Print("OceanRelay: bu lenh #", id, " vuot InpMaxTotalLots");
            continue;
        }
        double tp = rv_InpTP3Only ? tp3 : tps[k];
        string cm = StringFormat("%s#%d/TP%d", InpComment, seq, tpn);
        bool nearMkt = MathAbs(px - entry) <= MathMax(tol, minDist) + pt / 2; // dang sat Entry: vao thi truong nhu thuong
        int err = 0;
        bool sent = false;
        if (nearMkt) {
            if (!(buy ? (tp > px) : (tp < px))) {
                why = "bad_levels";
                continue;
            }
            if (MathAbs(tp - px) < minDist || MathAbs(px - sl) < minDist) {
                why = "bad_stops";
                continue;
            }
            ResetLastError();
            int tk = OrderSend(sym, buy ? OP_BUY : OP_SELL, lot, NormalizeDouble(px, dg), rv_InpSlippagePts,
                               NormalizeDouble(sl, dg), NormalizeDouble(tp, dg), cm, InpMagic, 0, clrNONE);
            if (tk > 0) {
                d++;
                continue;
            }
            err = GetLastError();
        } else {
            // Lenh cho: SL va TP cua chan phai cach Entry it nhat stops level.
            if (MathAbs(entry - sl) < minDist || MathAbs(tp - entry) < minDist) {
                why = "bad_stops";
                continue;
            }
            sent = PlacePending(sym, buy, lot, entry, sl, tp, cm, recv + MakeupSec(), px, err);
            if (sent) {
                p++;
                Print("OceanRelay: BU LENH #", id, " chan TP", tpn, " dat lenh cho tai ", DoubleToString(entry, dg), " (gia hien tai ", DoubleToString(px, dg),
                      ", het han sau ", (int)(recv + MakeupSec() - TimeCurrent()), "s)");
                continue;
            }
        }
        why = "failed:" + (string)err;
        Print("OceanRelay: bu lenh #", id, " chan TP", tpn, " that bai retcode=", err, " ", ErrorDescription(err), IsTransientErr(err) ? " -> se bu lai khi Server giao lai" : "");
        if (IsTransientErr(err)) {
            canTrade = false; // dung luot nay; Server giao lai sau 15 giay
            continue;
        }
        if (err == 129 || err == 130)
            continue; // chi chan nay sai gia/muc (129 invalid price, 130 invalid stops), chan khac van thu
        stop = true;  // loi khong the khac phuc (het tien, qua nhieu lenh cho...): ngung
    }

    if (d + p == n) {
        if (p == 0)
            return "opened:" + (string)d;
        if (d == 0)
            return "pending:" + (string)p;
        return "opened:" + (string)d + "+pending:" + (string)p;
    }
    if (why == "")
        why = "retry_timeout";
    if (d + p == 0)
        return why;
    StringReplace(why, ":", "_");
    StringReplace(why, ",", "_");
    return "partial:" + (string)(d + p) + "/" + (string)n + "_" + why;
}

// Mo rong SL/TP so voi tin hieu goc theo don vi GIA (khong phai pip). Duong = XA hon (BUY: SL xuong/TP len, SELL: SL len/TP xuong); AM = GAN lai; 0 = giu nguyen.
// Sau khi dieu chinh kiem lai thu tu: BUY SL < Entry < TP1 <= TP2 <= TP3 (SELL nguoc lai). Sai thu tu thi tra false va KHONG sua SL/TP.
bool ApplySlTpExtend(const bool buy, const double entry, double &sl, double &tp1, double &tp2, double &tp3)
{
    if(rv_InpSLExtend == 0 && rv_InpTP1Extend == 0 && rv_InpTP2Extend == 0 && rv_InpTP3Extend == 0) return true;
    double n0 = buy ? sl - rv_InpSLExtend : sl + rv_InpSLExtend;
    double n1 = buy ? tp1 + rv_InpTP1Extend : tp1 - rv_InpTP1Extend;
    double n2 = buy ? tp2 + rv_InpTP2Extend : tp2 - rv_InpTP2Extend;
    double n3 = buy ? tp3 + rv_InpTP3Extend : tp3 - rv_InpTP3Extend;
    bool ok = buy ? (n0 < entry && entry < n1 && n1 <= n2 && n2 <= n3) : (n0 > entry && entry > n1 && n1 >= n2 && n2 >= n3);
    if(!ok)
    {
        Print("OceanRelay: SL/TP sau khi dieu chinh sai thu tu so voi Entry ", DoubleToString(entry, 5), " (SL ", DoubleToString(n0, 5), " TP1 ", DoubleToString(n1, 5), " TP2 ", DoubleToString(n2, 5), " TP3 ", DoubleToString(n3, 5), ") -> bo tin hieu");
        return false;
    }
    Print("OceanRelay: dieu chinh SL/TP (gia): SL ", DoubleToString(sl, 5), "->", DoubleToString(n0, 5),
          " | TP1 ", DoubleToString(tp1, 5), "->", DoubleToString(n1, 5),
          " | TP2 ", DoubleToString(tp2, 5), "->", DoubleToString(n2, 5),
          " | TP3 ", DoubleToString(tp3, 5), "->", DoubleToString(n3, 5));
    sl = n0; tp1 = n1; tp2 = n2; tp3 = n3;
    return true;
}

// Server giao lai tin hieu da duoc EA nay danh dau (con thieu chan): bu cac chan chua co vi the/lenh cho. Tra ve ket qua de ack.
string MakeupRedeliver(ulong id, string side, string symbol, double entry, double sl, double tp1, double tp2, double tp3, int ageSec) {
    int seq = 0, day = 0;
    if (!LookupSeq(id, seq, day))
        return "received"; // khong biet chan nao da vao (EA doi cu xu ly): khong dam bu, tranh mo lap
    if (ageSec > MakeupSec())
        return "received";
    string sym = ResolveSymbol(symbol);
    if (sym == "" || MarketInfo(sym, MODE_POINT) <= 0)
        return "no_symbol";
    bool buy = (side == "buy");
    bool ok = buy ? (sl < entry && entry < tp1 && tp1 <= tp2 && tp2 <= tp3) : (sl > entry && entry > tp1 && tp1 >= tp2 && tp2 >= tp3);
    if (!ok)
        return "bad_levels";
    if (!ApplySlTpExtend(buy, entry, sl, tp1, tp2, tp3))
        return "bad_levels";
    string lw = "";
    double lot = LegLot(sym, buy, entry, sl, rv_InpTP3Only ? 1 : 3, lw); // QUAN LY VON: tinh lai theo von hien tai
    if (lot <= 0)
        return lw;
    Print("OceanRelay: Server giao lai #", id, " (lenh so ", seq, ", ", ageSec, "s) -> kiem tra va bu chan con thieu");
    string res = MakeupLegs(id, seq, day, buy, sym, entry, sl, tp1, tp2, tp3, lot, TimeCurrent() - ageSec, "");
    MarkFinal(id, res);
    Print("OceanRelay: bu lenh #", id, " ket qua: ", res);
    return res;
}

// Moi giay: huy lenh cho cua EA da qua han (lop du phong, phong khi san khong ho tro han lenh).
void CleanupPending() {
    for (int i = OrdersTotal() - 1; i >= 0; i--) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
            continue;
        if (OrderMagicNumber() != InpMagic || !IsPendingOp(OrderType()))
            continue;
        int tk = OrderTicket();
        string nm = PxGv((ulong)tk);
        if (!GlobalVariableCheck(nm))
            continue;
        if (TimeCurrent() < (datetime)GlobalVariableGet(nm))
            continue;
        ResetLastError();
        if (OrderDelete(tk)) {
            Print("OceanRelay: da huy lenh cho bu ", tk, " (het han)");
            GlobalVariableDel(nm);
        } else {
            int err = GetLastError();
            Print("OceanRelay: KHONG huy duoc lenh cho ", tk, " retcode=", err, " ", ErrorDescription(err));
        }
    }
}

// Lenh cho gui len Server: ticket,symbol,type,vol,price,sl,tp,conLaiGiay;...  (type: buylimit|buystop|selllimit|sellstop)
string BuildOrders() {
    string s = "";
    int cnt = 0;
    for (int i = 0; i < OrdersTotal() && cnt < 50; i++) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
            continue;
        if (OrderMagicNumber() != InpMagic)
            continue;
        int ty = OrderType();
        string t = "";
        if (ty == OP_BUYLIMIT)
            t = "buylimit";
        else if (ty == OP_BUYSTOP)
            t = "buystop";
        else if (ty == OP_SELLLIMIT)
            t = "selllimit";
        else if (ty == OP_SELLSTOP)
            t = "sellstop";
        else
            continue;
        string sym0 = OrderSymbol();
        int dg = (int)MarketInfo(sym0, MODE_DIGITS);
        string sym = sym0;
        StringReplace(sym, ",", "_");
        StringReplace(sym, ";", "_");
        int tk = OrderTicket();
        string left = "";
        string nm = PxGv((ulong)tk);
        if (GlobalVariableCheck(nm))
            left = IntegerToString(MathMax(0, (int)((datetime)GlobalVariableGet(nm) - TimeCurrent())));
        s += StringFormat("%d,%s,%s,%.2f,%s,%s,%s,%s;", tk, sym, t, OrderLots(),
                          DoubleToString(OrderOpenPrice(), dg),
                          DoubleToString(OrderStopLoss(), dg),
                          DoubleToString(OrderTakeProfit(), dg), left);
        cnt++;
    }
    return s;
}

// Setup (input) gui len Server de hien tren giao dien va de Server biet EA co bat bu lenh khong. Khong gui dia chi Gateway/Terminal ID.
string CfgKv(string k, string v) {
    StringReplace(v, ";", " ");
    StringReplace(v, "=", " ");
    StringReplace(v, "\n", " ");
    StringReplace(v, "\r", " ");
    return k + "=" + v + ";";
}
string B01(bool v) {
    return v ? "1" : "0";
}
string BuildCfg() {
    string s = "";
    s += CfgKv("InpAllowTrading", B01(InpAllowTrading));
    s += CfgKv("InpLotPerOrder", DoubleToString(rv_InpLotPerOrder, 2));
    s += CfgKv("InpMaxTotalLots", DoubleToString(rv_InpMaxTotalLots, 2));
    s += CfgKv("InpMaxAgeSec", IntegerToString(rv_InpMaxAgeSec));
    s += CfgKv("InpMaxDevPoints", IntegerToString(InpMaxDevPoints));
    s += CfgKv("InpSlippagePts", IntegerToString(rv_InpSlippagePts));
    s += CfgKv("InpTP3Only", B01(rv_InpTP3Only));
    s += CfgKv("InpSLExtend", DoubleToString(rv_InpSLExtend, 2));
    s += CfgKv("InpTP1Extend", DoubleToString(rv_InpTP1Extend, 2));
    s += CfgKv("InpTP2Extend", DoubleToString(rv_InpTP2Extend, 2));
    s += CfgKv("InpTP3Extend", DoubleToString(rv_InpTP3Extend, 2));
    s += CfgKv("InpMagic", IntegerToString(InpMagic));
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
//| QUAN LY VON (v0.7.0, mac dinh TAT) - cung cong thuc ban MQL5     |
//| 1) LOT THEO % RUI RO (InpRiskPercent > 0): lot MOI CHAN =        |
//|    (Balance|Equity x %) / (lo cua 1 lot khi cham SL) / so chan,  |
//|    lam tron XUONG theo buoc lot. MT4 khong co OrderCalcProfit nen|
//|    lo/lot = khoang SL / MODE_TICKSIZE x MODE_TICKVALUE (tien tai |
//|    khoan). Tai khoan cent: tinh theo cent nen lot tu dung.       |
//| 2) GIOI HAN LO TRONG NGAY (TOAN tai khoan, gio san TimeCurrent): |
//|    lo da dong (tab Account History PHAI co du lich su tu dau ngay)|
//|    + dang chay >= gioi han thi ngung vao lenh moi toi het ngay   |
//|    (ack daily_stop), huy lenh cho cua EA, dong lenh cua EA neu   |
//|    InpDailyLossCloseAll. Xem src/shared/risk.ts, docs/ea/RISK.md.|
//+------------------------------------------------------------------+
int VolDigits(double st) { if(st >= 1) return 0; if(st >= 0.1) return 1; if(st >= 0.01) return 2; return 3; }

// Lo (tien tai khoan, > 0) cua 1 lot khi gia chay tu `open` toi `sl`. 0 = khong tinh duoc.
double LossPerLot(string sym, double open, double sl) {
    if (open <= 0 || sl <= 0 || MathAbs(open - sl) <= 0)
        return 0;
    double ts = MarketInfo(sym, MODE_TICKSIZE);
    double tv = MarketInfo(sym, MODE_TICKVALUE);
    if (ts <= 0 || tv <= 0)
        return 0;
    return MathAbs(open - sl) / ts * tv;
}

// Lot MOI CHAN cua tin hieu. InpRiskPercent = 0: lot co dinh y nhu cu. Tra 0 = bo tin hieu, why = ma ack (risk_lot_small | risk_calc).
double LegLot(string sym, bool buy, double entry, double sl, int n, string& why) {
    why = "";
    double fixedLot = NormVol(sym, rv_InpTP3Only ? rv_InpLotPerOrder * 3 : rv_InpLotPerOrder);
    if (rv_InpRiskPercent <= 0)
        return fixedLot;
    if (n < 1)
        n = 1;
    double base = (rv_InpRiskBase == 1) ? AccountEquity() : AccountBalance();
    double money = base * rv_InpRiskPercent / 100.0;
    double px = MarketInfo(sym, buy ? MODE_ASK : MODE_BID);
    double open = (px > 0) ? (buy ? MathMax(entry, px) : MathMin(entry, px)) : entry;
    double lpl = LossPerLot(sym, open, sl);
    if (money <= 0 || lpl <= 0) {
        if (rv_InpRiskFallback == 1) {
            why = "risk_calc";
            Print("OceanRelay: khong tinh duoc lot theo rui ro cho ", sym, " -> bo tin hieu (InpRiskFallback=1)");
            return 0;
        }
        Print("OceanRelay: khong tinh duoc lot theo rui ro cho ", sym, " -> dung lot co dinh ", DoubleToString(fixedLot, 2));
        return fixedLot;
    }
    double mn = MarketInfo(sym, MODE_MINLOT), mx = MarketInfo(sym, MODE_MAXLOT), st = MarketInfo(sym, MODE_LOTSTEP);
    if (st <= 0)
        st = 0.01;
    double raw = money / lpl / n;
    double lot = MathFloor(raw / st + 1e-9) * st;
    if (mx > 0 && lot > mx)
        lot = mx;
    lot = NormalizeDouble(lot, VolDigits(st));
    if (lot <= 0 || lot < mn - 1e-9) {
        if (!rv_InpRiskUseMinLot) {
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

datetime DlDayStart(datetime now) {
    long h = (long)MathMax(0, MathMin(23, rv_InpDayStartHour)) * 3600;
    return (datetime)((((long)now - h) / 86400) * 86400 + h);
}
string DlGv() { return "OCEANDLS_" + LoginStr(); }  // = ngay (yyyymmdd cua moc dau ngay) da cham gioi han
string DlGvL() { return "OCEANDLL_" + LoginStr(); } // = gioi han luc cham

// Moi giay (goi tu EntryBlocked): tinh lo trong ngay, chot khi cham gioi han, bao Server khi trang thai doi.
void DailyLossEval() {
    uint t = GetTickCount();
    if (g_dlEvalMs != 0 && t - g_dlEvalMs < 1000)
        return;
    g_dlEvalMs = (t == 0) ? 1 : t;
    bool was = g_dlStop;
    if (rv_InpDailyLossPct <= 0 && rv_InpDailyLossMoney <= 0) {
        g_dlStop = false;
        g_dlLoss = 0;
        g_dlLimit = 0;
        if (was) {
            g_pingN = 0;
            Print("OceanRelay: da tat gioi han lo trong ngay -> duoc vao lenh tro lai");
        }
        return;
    }
    datetime now = TimeCurrent();
    datetime ds = DlDayStart(now);
    int today = DayOf(ds);
    double closed = 0;
    for (int i = OrdersHistoryTotal() - 1; i >= 0; i--) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_HISTORY))
            continue;
        if (OrderType() != OP_BUY && OrderType() != OP_SELL)
            continue; // bo nap/rut (6), credit (7), lenh cho da huy
        if (OrderCloseTime() < ds)
            continue;
        closed += OrderProfit() + OrderSwap() + OrderCommission();
    }
    double fl = 0;
    for (int i = OrdersTotal() - 1; i >= 0; i--) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
            continue;
        if (OrderType() != OP_BUY && OrderType() != OP_SELL)
            continue;
        fl += OrderProfit() + OrderSwap() + OrderCommission();
    }
    double startBal = AccountBalance() - closed;
    double pnl = closed + fl;
    g_dlLoss = (pnl < 0) ? -pnl : 0;
    double lim = 0;
    if (rv_InpDailyLossPct > 0 && startBal > 0)
        lim = startBal * rv_InpDailyLossPct / 100.0;
    if (rv_InpDailyLossMoney > 0 && (lim == 0 || rv_InpDailyLossMoney < lim))
        lim = rv_InpDailyLossMoney;
    g_dlLimit = lim;
    bool latched = lim > 0 && GlobalVariableCheck(DlGv()) && (int)GlobalVariableGet(DlGv()) == today && GlobalVariableCheck(DlGvL()) && lim <= GlobalVariableGet(DlGvL()) + 1e-9;
    if (!latched && lim > 0 && g_dlLoss >= lim - 1e-9) {
        GlobalVariableSet(DlGv(), (double)today);
        GlobalVariableSet(DlGvL(), lim);
        latched = true;
        Print("OceanRelay: CHAM GIOI HAN LO TRONG NGAY: lo ", DoubleToString(g_dlLoss, 2), " >= ", DoubleToString(lim, 2),
              " -> NGUNG VAO LENH MOI toi ", IntegerToString(rv_InpDayStartHour), ":00 gio san ngay mai", rv_InpDailyLossCloseAll ? ", dong het lenh cua EA" : "");
    }
    g_dlStop = latched;
    if (g_dlStop != was) {
        g_pingN = 0; // bao Server/Worker ngay o nhip ping ke tiep (cfg= co DailyStop)
        if (!g_dlStop)
            Print("OceanRelay: het ngung vi lo trong ngay (sang ngay moi hoac da doi gioi han) -> duoc vao lenh tro lai");
    }
    if (g_dlStop)
        DailyStopCleanup();
}

// Dang ngung vi lo trong ngay: huy lenh cho cua EA va dong lenh cua EA neu bat. Toi da 5 giay/lan.
void DailyStopCleanup() {
    uint t = GetTickCount();
    if (g_dlCleanMs != 0 && t - g_dlCleanMs < 5000)
        return;
    g_dlCleanMs = (t == 0) ? 1 : t;
    if (!InpAllowTrading || !IsConnected())
        return;
    for (int i = OrdersTotal() - 1; i >= 0; i--) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_TRADES) || OrderMagicNumber() != InpMagic)
            continue;
        int ty = OrderType();
        int tk = OrderTicket();
        if (ty == OP_BUY || ty == OP_SELL) {
            if (!rv_InpDailyLossCloseAll)
                continue;
            RefreshRates();
            double cp = MarketInfo(OrderSymbol(), ty == OP_BUY ? MODE_BID : MODE_ASK);
            if (OrderClose(tk, OrderLots(), cp, rv_InpSlippagePts, clrNONE))
                Print("OceanRelay: dong lenh ", tk, " (cham gioi han lo trong ngay)");
            else
                Print("OceanRelay: KHONG dong duoc lenh ", tk, " err=", GetLastError(), " -> thu lai sau 5 giay");
        } else {
            if (OrderDelete(tk)) {
                GlobalVariableDel(PxGv((ulong)tk));
                Print("OceanRelay: huy lenh cho ", tk, " (ngung vi lo trong ngay)");
            } else
                Print("OceanRelay: KHONG huy duoc lenh cho ", tk, " err=", GetLastError());
        }
    }
}

// "" = khong ngung; khac "" = ly do (EntryBlocked tra "daily_stop").
string DailyStopText() {
    DailyLossEval();
    if (!g_dlStop)
        return "";
    return "lo trong ngay " + DoubleToString(g_dlLoss, 2) + " >= gioi han " + DoubleToString(g_dlLimit, 2) + " (toi " + IntegerToString(rv_InpDayStartHour) + ":00 gio san)";
}

string RiskLabel() {
    string l = rv_InpRiskPercent > 0 ? DoubleToString(rv_InpRiskPercent, 2) + "% " + (rv_InpRiskBase == 1 ? "Equity" : "Balance") : "lot co dinh " + DoubleToString(rv_InpLotPerOrder, 2);
    string d = (rv_InpDailyLossPct <= 0 && rv_InpDailyLossMoney <= 0) ? "TAT" : DoubleToString(g_dlLoss, 2) + "/" + DoubleToString(g_dlLimit, 2) + (g_dlStop ? " DA NGUNG VAO LENH" : "");
    return "Lot: " + l + " | Lo ngay: " + d;
}

//+------------------------------------------------------------------+
//| Mo 3 lenh (hoac 1 lenh neu InpTP3Only) cung SL, TP1/TP2/TP3.     |
//| Tra ve chuoi ket qua de ack. Moi buoc chan deu tra ve ma ro rang.|
//+------------------------------------------------------------------+
string OnEntrySignal(ulong id, string side, string symbol, string tf, double entry, double sl,
                     double tp1, double tp2, double tp3, int ageSec) {
    g_last = StringFormat("#%s %s %s %s entry=%.2f sl=%.2f tp1=%.2f tp2=%.2f tp3=%.2f (%ds)", (string)id, side, symbol, tf, entry, sl, tp1, tp2, tp3, ageSec);
    Print("OceanRelay TIN HIEU: ", g_last);
    BarsWarmSignal(symbol, tf); // v0.10.0: giu am lich su cho anh chart cua tin hieu nay
    if (!InpAllowTrading)
        return "trading_off";
    if (!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED)) {
        Print("OceanRelay: Algo Trading tat");
        return "trading_off";
    }
    string blkEntry = EntryBlocked();
    if (blkEntry != "") {
        Print("OceanRelay: bo #", id, " - ", g_blockWhy);
        return blkEntry;
    }
    // Tin hieu qua han thuong: neu bat bu lenh va con trong cua so N giay thi KHONG bo, chuyen sang dat bu lenh cho (Limit/Stop).
    bool stale = (ageSec > rv_InpMaxAgeSec);
    if (stale && !(MakeupOn() && ageSec <= MakeupSec())) {
        Print("OceanRelay: bo #", id, " qua cu (", ageSec, "s)");
        return "too_old";
    }
    string sigSymbol = symbol;
    symbol = ResolveSymbol(sigSymbol);
    if (symbol == "") {
        Print("OceanRelay: khong co symbol ", sigSymbol, " o san nay (kiem OCEAN_SYMBOL_MAP o Gateway)");
        return "no_symbol";
    }

    bool buy = (side == "buy");
    double ask = MarketInfo(symbol, MODE_ASK), bid = MarketInfo(symbol, MODE_BID);
    double pt = MarketInfo(symbol, MODE_POINT);
    int dg = (int)MarketInfo(symbol, MODE_DIGITS);
    if (ask <= 0 || bid <= 0 || pt <= 0)
        return "no_symbol";
    double px = buy ? ask : bid;

    // Thu tu muc theo Entry: mua SL < Entry < TP1 <= TP2 <= TP3, ban nguoc lai.
    bool ordOk = buy ? (sl < entry && entry < tp1 && tp1 <= tp2 && tp2 <= tp3) : (sl > entry && entry > tp1 && tp1 >= tp2 && tp2 >= tp3);
    if (!ordOk) {
        Print("OceanRelay: bo #", id, " SL/TP sai phia so voi Entry");
        return "bad_levels";
    }
    if (!ApplySlTpExtend(buy, entry, sl, tp1, tp2, tp3))
        return "bad_levels"; // SL/TP thuc te dat len san = goc + muc dieu chinh
    int n = rv_InpTP3Only ? 1 : 3;
    string lw = "";
    double lotEach = LegLot(symbol, buy, entry, sl, n, lw); // QUAN LY VON: lot co dinh (nhu cu) hoac theo % rui ro
    if (lotEach <= 0)
        return lw;
    if (TotalExposureLots() + lotEach * n > rv_InpMaxTotalLots + 1e-9) {
        Print("OceanRelay: bo #", id, " vuot InpMaxTotalLots");
        return "max_lots";
    }

    bool dev = (InpMaxDevPoints > 0 && MathAbs(px - entry) > InpMaxDevPoints * pt);
    if (stale || dev) {
        if (!MakeupOn()) {
            Print("OceanRelay: bo #", id, " gia lech Entry ", DoubleToString(MathAbs(px - entry) / pt, 0), " point");
            return "price_dev";
        }
        // Tin hieu tre hoac gia da di xa Entry: khong duoi theo gia, dat lenh cho (Limit/Stop) tai Entry cho ca cac chan.
        MarkDone(id);
        int bday = 0;
        int bseq = NextSeq(bday);
        GlobalVariableSet(IdGv(id), (double)bday * 10000.0 + (double)bseq);
        Print("OceanRelay: tin hieu #", id, " -> lenh so ", bseq, " cua ngay ", bday, stale ? " (qua han thuong -> bu lenh)" : " (gia lech Entry -> bu lenh)");
        string rb = MakeupLegs(id, bseq, bday, buy, symbol, entry, sl, tp1, tp2, tp3, lotEach, TimeCurrent() - ageSec, stale ? "retry_timeout" : "price_dev");
        MarkFinal(id, rb);
        Print("OceanRelay: #", id, " (lenh so ", bseq, ") bu lenh: ", rb);
        return rb;
    }
    // SL/TP phai dung phia so voi GIA HIEN TAI (Server da kiem phia theo Entry, day la kiem lan 2 theo gia that)
    bool ok = buy ? (sl < px && tp1 > px && tp1 <= tp2 && tp2 <= tp3) : (sl > px && tp1 < px && tp1 >= tp2 && tp2 >= tp3);
    if (!ok) {
        Print("OceanRelay: bo #", id, " SL/TP sai phia so voi gia hien tai");
        return "bad_levels";
    }
    double minDist = MarketInfo(symbol, MODE_STOPLEVEL) * pt;
    if (MathAbs(px - sl) < minDist || MathAbs(tp1 - px) < minDist) {
        Print("OceanRelay: bo #", id, " SL/TP gan hon stops level");
        return "bad_stops";
    }

    // Ghi nho id TRUOC khi goi san: loi giua chung thi khong bao gio mo lap.
    MarkDone(id);
    int seqDay = 0;
    int seq = NextSeq(seqDay);
    GlobalVariableSet(IdGv(id), (double)seqDay * 10000.0 + (double)seq);
    Print("OceanRelay: tin hieu #", id, " -> lenh so ", seq, " cua ngay ", seqDay);
    double tps[3];
    tps[0] = tp1;
    tps[1] = tp2;
    tps[2] = tp3;
    int opened = 0;
    int lastRc = 0;
    for (int k = 0; k < n; k++) {
        double tp = rv_InpTP3Only ? tp3 : tps[k];
        string cm = StringFormat("%s#%d/TP%d", InpComment, seq, rv_InpTP3Only ? 3 : k + 1);
        double price = NormalizeDouble(MarketInfo(symbol, buy ? MODE_ASK : MODE_BID), dg);
        ResetLastError();
        int ticket = OrderSend(symbol, buy ? OP_BUY : OP_SELL, lotEach, price, rv_InpSlippagePts,
                               NormalizeDouble(sl, dg), NormalizeDouble(tp, dg), cm, InpMagic, 0, clrNONE);
        if (ticket > 0)
            opened++;
        else {
            lastRc = GetLastError();
            Print("OceanRelay: lenh TP", k + 1, " that bai retcode=", lastRc, " ", ErrorDescription(lastRc));
        }
    }
    Print("OceanRelay: #", id, " (lenh so ", seq, ") da mo ", opened, "/", n, " lenh");
    string res;
    if (opened == n)
        res = "opened:" + (string)opened;
    else if (MakeupOn() && IsTransientErr(lastRc)) {
        // Loi tam thoi (mat ket noi, requote, timeout...): dat lenh cho tai Entry cho cac chan con thieu.
        res = MakeupLegs(id, seq, seqDay, buy, symbol, entry, sl, tp1, tp2, tp3, lotEach, TimeCurrent() - ageSec, "failed:" + (string)lastRc);
    } else if (opened == 0)
        res = "failed:" + (string)lastRc;
    else
        res = "partial:" + (string)opened + "/" + (string)n + "_failed_" + (string)lastRc;
    MarkFinal(id, res);
    return res;
}

// Khuon cap nhat (closeStatus): chua biet gia tri cu the nen CHI GHI NHAN, khong tu dong dong/doi SL.
void OnUpdateSignal(ulong id, string side, string status, string symbol, string tf, double entry, double sl, double tp) {
    g_last = StringFormat("#%s CAP NHAT %s %s %s %s", (string)id, side, status, symbol, tf);
    Print("OceanRelay CAP NHAT: ", g_last);
}

//+------------------------------------------------------------------+
//| BREAKEVEN: khi lenh TPn (n = InpBETrigger: 1 hoac 2) cua mot tin |
//| hieu chot lai (dong do cham TP), doi SL cac lenh co so TP > n    |
//| con mo cua tin hieu do ve gan GIA VAO THUC TE N don vi.          |
//|  - Chi dich SL theo huong co loi, khong bao gio keo SL ra xa.    |
//|  - Chi lam khi InpAllowTrading bat (cung cong tac tong).         |
//|  - Moi nhom lenh chi lam mot lan: Global Variable                |
//|    OCEANBE_<login>_<yyyymmdd*10000+so>, khoi dong lai khong lam. |
//|  - Lenh TPn dong vi SL/dong tay/stop out thi KHONG doi SL.       |
//|  - MT4: khong co ly do dong lenh, nen nhan biet "dong do cham TP"|
//|    bang comment "[tp]"/"[sl]" cua san, neu khong co thi so sanh  |
//|    gia dong voi TP cua lenh.                                     |
//|  - Can tab Account History co du lich su (ngay hom nay tro len). |
//|  - InpTP3Only (1 lenh duy nhat) thi BreakEven khong co tac dung. |
//+------------------------------------------------------------------+
#define BE_MAX_TRY 300 // so lan thu toi da / nhom lenh (moi giay 1 lan)

// Moi nhom lenh (3 chan cua 1 tin hieu) duoc dinh danh bang khoa = ngay*10000 + so thu tu trong ngay,
// vi so thu tu tren comment bat dau lai moi ngay. Ngay lay theo thoi gian mo lenh (OrderOpenTime).
ulong g_beKey[64];
int g_beTry[64];
int g_beN = 0;

string BeLabel() {
    if (!rv_InpBEEnable)
        return "TAT";
    return "BAT (sau TP" + IntegerToString((int)rv_InpBETrigger) + ", SL " + (rv_InpBELockProfit ? "khoa lai " : "phia lo ") + DoubleToString(MathAbs(rv_InpBEOffset), 2) + (rv_InpBEUnit == BE_UNIT_PIPS ? " pip" : " gia") + " so voi gia vao)";
}

ulong BeKeyOf(int day, int seq) {
    return (ulong)day * 10000 + (ulong)seq;
}
string BeGv(ulong key) {
    return "OCEANBE_" + (string)AccountInfoInteger(ACCOUNT_LOGIN) + "_" + (string)key;
}

// Tang va tra ve so lan da thu cua nhom lenh nay (de khong thu mai mai).
int BeBump(ulong key) {
    for (int i = 0; i < g_beN; i++)
        if (g_beKey[i] == key) {
            g_beTry[i]++;
            return g_beTry[i];
        }
    if (g_beN < 64) {
        g_beKey[g_beN] = key;
        g_beTry[g_beN] = 1;
        g_beN++;
        return 1;
    }
    for (int i = 1; i < 64; i++) {
        g_beKey[i - 1] = g_beKey[i];
        g_beTry[i - 1] = g_beTry[i];
    }
    g_beKey[63] = key;
    g_beTry[63] = 1;
    return 1;
}

// Doc so thu tu va so TP tu comment "<InpComment>#<so>/TP<n>". false = khong phai lenh cua EA.
bool ParseComment(string cm, int& seq, int& tpn) {
    string pre = InpComment + "#";
    int pl = StringLen(pre);
    if (StringFind(cm, pre) != 0)
        return false;
    int slash = StringFind(cm, "/TP", pl);
    if (slash < 0)
        return false;
    long v = StringToInteger(StringSubstr(cm, pl, slash - pl));
    long t = StringToInteger(StringSubstr(cm, slash + 3));
    if (v <= 0 || t < 1 || t > 3)
        return false;
    seq = (int)v;
    tpn = (int)t;
    return true;
}

double BeOffsetPrice(string sym) {
    double off = MathAbs(rv_InpBEOffset);
    if (rv_InpBEUnit == BE_UNIT_PIPS)
        off = off * MarketInfo(sym, MODE_POINT) * 10.0;
    return off;
}

// Lenh LICH SU dang duoc chon: 1 = dong do cham TP; 0 = dong vi ly do khac (SL, dong tay...).
int ClosedByTp() {
    string cm = OrderComment();
    if (StringFind(cm, "[tp]") >= 0)
        return 1;
    if (StringFind(cm, "[sl]") >= 0)
        return 0;
    string sym = OrderSymbol();
    double pt = MarketInfo(sym, MODE_POINT);
    double tol = MathMax(2.0 * pt, MarketInfo(sym, MODE_SPREAD) * pt);
    double tp = OrderTakeProfit();
    if (tp > 0 && MathAbs(OrderClosePrice() - tp) <= tol)
        return 1;
    return 0;
}

// 1 = lenh TPn cua nhom da dong do cham TP; 0 = dong vi ly do khac (SL, dong tay...); -1 = chua thay trong lich su.
// tRef = thoi gian mo cua mot lenh con lai trong nhom: chi nhan lenh TPn mo trong +-300 giay quanh moc nay,
// nen lenh cung so thu tu cua ngay khac khong bi nham.
int TpClosedByTp(int seq, int n, datetime tRef) {
    string want = InpComment + "#" + IntegerToString(seq) + "/TP" + IntegerToString(n);
    // Chan bu (lenh cho khop sau) co the mo muon hon cac chan khac toi InpMakeupExpirySec giay: noi rong cua so.
    long tol = 300 + (MakeupOn() ? (long)MakeupSec() : 0);
    int total = OrdersHistoryTotal();
    for (int i = total - 1; i >= 0; i--) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_HISTORY))
            continue;
        if (OrderMagicNumber() != InpMagic)
            continue;
        int ty = OrderType();
        if (ty != OP_BUY && ty != OP_SELL)
            continue;
        if (StringFind(OrderComment(), want) != 0)
            continue;
        if (MathAbs((long)OrderOpenTime() - (long)tRef) > tol)
            continue;
        return ClosedByTp();
    }
    return -1;
}

// Doi SL cac lenh con mo (so TP > n) cua nhom (seq, day). true = moi lenh da o SL moi hoac tot hon.
bool ApplyBreakEven(int seq, int day, int n) {
    bool allOk = true;
    for (int i = OrdersTotal() - 1; i >= 0; i--) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
            continue;
        int ty = OrderType();
        if (ty != OP_BUY && ty != OP_SELL)
            continue;
        if (OrderMagicNumber() != InpMagic)
            continue;
        int ps = 0, tpn = 0;
        if (!ParseComment(OrderComment(), ps, tpn) || ps != seq || tpn <= n)
            continue;
        if (DayOf(OrderOpenTime()) != day)
            continue;

        int tk = OrderTicket();
        string sym = OrderSymbol();
        bool buy = (ty == OP_BUY);
        double open = OrderOpenPrice();
        double curSl = OrderStopLoss();
        double tp = OrderTakeProfit();
        double pt = MarketInfo(sym, MODE_POINT);
        int dg = (int)MarketInfo(sym, MODE_DIGITS);
        double off = BeOffsetPrice(sym);
        double want = buy ? (rv_InpBELockProfit ? open + off : open - off) : (rv_InpBELockProfit ? open - off : open + off);
        want = NormalizeDouble(want, dg);

        // SL hien tai da tot hon hoac bang muc moi: khong dong vao (khong bao gio keo SL ra xa).
        if (curSl > 0 && (buy ? curSl >= want - pt / 2 : curSl <= want + pt / 2))
            continue;

        // SL moi phai cach gia thi truong it nhat stops level (BUY: duoi Bid, SELL: tren Ask).
        double minDist = MarketInfo(sym, MODE_STOPLEVEL) * pt;
        double bid = MarketInfo(sym, MODE_BID), ask = MarketInfo(sym, MODE_ASK);
        bool valid = buy ? (want < bid - minDist) : (want > ask + minDist);
        if (!valid) {
            allOk = false;
            continue;
        }

        ResetLastError();
        if (OrderModify(tk, open, want, tp, 0, clrNONE))
            Print("OceanRelay BREAKEVEN: lenh so ", seq, " TP", tpn, " ticket ", tk, " SL ", DoubleToString(curSl, dg), " -> ", DoubleToString(want, dg));
        else {
            allOk = false;
            int err = GetLastError();
            Print("OceanRelay BREAKEVEN: doi SL ticket ", tk, " that bai retcode=", err, " ", ErrorDescription(err));
        }
    }
    return allOk;
}

// Bo dem nhom lenh dung cho ManageBreakEven (bien toan cuc de MQL4 strict khong bao "uninitialized"; moi lan chay deu ghi lai tu dau).
ulong g_bgKeys[32];
int g_bgSeqs[32];
int g_bgDays[32];
int g_bgMask[32];      // bit (n-1) = lenh TPn cua nhom dang con mo
datetime g_bgTref[32]; // thoi gian mo cua 1 lenh trong nhom

// Chay moi giay. Nhe khi khong co viec: chi quet danh sach lenh dang mo.
void ManageBreakEven() {
    if (!rv_InpBEEnable || !InpAllowTrading)
        return;
    if (!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED))
        return;
    int trig = (int)rv_InpBETrigger;

    int cnt = 0;
    for (int i = 0; i < OrdersTotal(); i++) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
            continue;
        int ty = OrderType();
        if (ty != OP_BUY && ty != OP_SELL)
            continue;
        if (OrderMagicNumber() != InpMagic)
            continue;
        int seq = 0, tpn = 0;
        if (!ParseComment(OrderComment(), seq, tpn))
            continue;
        datetime ot = OrderOpenTime();
        int day = DayOf(ot);
        ulong key = BeKeyOf(day, seq);
        int g = -1;
        for (int k = 0; k < cnt; k++)
            if (g_bgKeys[k] == key) {
                g = k;
                break;
            }
        if (g < 0) {
            if (cnt >= 32)
                continue;
            g = cnt++;
            g_bgKeys[g] = key;
            g_bgSeqs[g] = seq;
            g_bgDays[g] = day;
            g_bgMask[g] = 0;
            g_bgTref[g] = ot;
        }
        g_bgMask[g] |= (1 << (tpn - 1));
    }

    for (int g = 0; g < cnt; g++) {
        bool trigOpen = ((g_bgMask[g] >> (trig - 1)) & 1) != 0;
        bool laterOpen = (g_bgMask[g] >> trig) != 0; // con lenh co so TP lon hon trig
        if (trigOpen || !laterOpen)
            continue; // chua toi luc, hoac khong con lenh nao de doi
        ulong key = g_bgKeys[g];
        if (HasPendingLeg(g_bgSeqs[g], g_bgDays[g], trig))
            continue; // chan TP<=trig con dang cho khop (lenh bu): chua toi luc doi SL
        if (GlobalVariableCheck(BeGv(key)))
            continue; // da xu ly (xong hoac bo qua)

        int r = TpClosedByTp(g_bgSeqs[g], trig, g_bgTref[g]);
        if (r == 0) {
            GlobalVariableSet(BeGv(key), 0);
            Print("OceanRelay BREAKEVEN: lenh so ", g_bgSeqs[g], " (", g_bgDays[g], ") TP", trig, " dong khong phai do cham TP -> khong doi SL");
            continue;
        }
        if (r == 1 && ApplyBreakEven(g_bgSeqs[g], g_bgDays[g], trig)) {
            GlobalVariableSet(BeGv(key), 1);
            continue;
        }
        if (BeBump(key) >= BE_MAX_TRY) {
            GlobalVariableSet(BeGv(key), 0);
            Print("OceanRelay BREAKEVEN: lenh so ", g_bgSeqs[g], " (", g_bgDays[g], ") bo cuoc sau ", BE_MAX_TRY, " lan thu (",
                  r < 0 ? "khong thay lenh dong TP trong lich su" : "SL moi khong hop le/bi san tu choi", ")");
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

// Lay gia TP1 cua nhom: lenh TP1 con mo -> TP cua no; da dong -> TP luc dong, khong co thi gia dong. false = khong tim thay.
bool GetTp1Price(int seq, int day, datetime tRef, double& px) {
    string want = InpComment + "#" + IntegerToString(seq) + "/TP1";
    for (int i = OrdersTotal() - 1; i >= 0; i--) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
            continue;
        int ty = OrderType();
        if (ty != OP_BUY && ty != OP_SELL)
            continue;
        if (OrderMagicNumber() != InpMagic)
            continue;
        int ps = 0, tpn = 0;
        if (!ParseComment(OrderComment(), ps, tpn) || ps != seq || tpn != 1)
            continue;
        if (DayOf(OrderOpenTime()) != day)
            continue;
        double t = OrderTakeProfit();
        if (t > 0) {
            px = t;
            return true;
        }
    }
    long tol = 300 + (MakeupOn() ? (long)MakeupSec() : 0);
    int total = OrdersHistoryTotal();
    for (int i = total - 1; i >= 0; i--) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_HISTORY))
            continue;
        if (OrderMagicNumber() != InpMagic)
            continue;
        int ty = OrderType();
        if (ty != OP_BUY && ty != OP_SELL)
            continue;
        if (StringFind(OrderComment(), want) != 0)
            continue;
        if (MathAbs((long)OrderOpenTime() - (long)tRef) > tol)
            continue;
        double t = OrderTakeProfit();
        px = (t > 0) ? t : OrderClosePrice();
        return px > 0;
    }
    return false;
}

// Doi SL cac lenh TP3 con mo cua nhom (seq, day) ve gia px. true = moi lenh da o SL moi hoac tot hon.
bool ApplySlToTp1(int seq, int day, double px) {
    bool allOk = true;
    for (int i = OrdersTotal() - 1; i >= 0; i--) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
            continue;
        int ty = OrderType();
        if (ty != OP_BUY && ty != OP_SELL)
            continue;
        if (OrderMagicNumber() != InpMagic)
            continue;
        int ps = 0, tpn = 0;
        if (!ParseComment(OrderComment(), ps, tpn) || ps != seq || tpn != 3)
            continue;
        if (DayOf(OrderOpenTime()) != day)
            continue;

        int tk = OrderTicket();
        string sym = OrderSymbol();
        bool buy = (ty == OP_BUY);
        double open = OrderOpenPrice();
        double curSl = OrderStopLoss();
        double tp = OrderTakeProfit();
        double pt = MarketInfo(sym, MODE_POINT);
        int dg = (int)MarketInfo(sym, MODE_DIGITS);
        double want = NormalizeDouble(px, dg);

        // SL hien tai da tot hon hoac bang muc moi: khong dong vao (khong bao gio keo SL ra xa).
        if (curSl > 0 && (buy ? curSl >= want - pt / 2 : curSl <= want + pt / 2))
            continue;

        // SL moi phai cach gia thi truong it nhat stops level (BUY: duoi Bid, SELL: tren Ask).
        double minDist = MarketInfo(sym, MODE_STOPLEVEL) * pt;
        double bid = MarketInfo(sym, MODE_BID), ask = MarketInfo(sym, MODE_ASK);
        bool valid = buy ? (want < bid - minDist) : (want > ask + minDist);
        if (!valid) {
            allOk = false;
            continue;
        }

        ResetLastError();
        if (OrderModify(tk, open, want, tp, 0, clrNONE))
            Print("OceanRelay SL->TP1: lenh so ", seq, " TP", tpn, " ticket ", tk, " SL ", DoubleToString(curSl, dg), " -> ", DoubleToString(want, dg));
        else {
            allOk = false;
            int err = GetLastError();
            Print("OceanRelay SL->TP1: doi SL ticket ", tk, " that bai retcode=", err, " ", ErrorDescription(err));
        }
    }
    return allOk;
}

string T1Label() {
    return (InpSLToTP1AfterTP2 && !rv_InpTP3Only) ? "BAT (TP2 chot -> SL TP3 ve TP1)" : "TAT";
}

// Chay moi giay. Nhe khi khong co viec: chi quet danh sach lenh dang mo. (Dung chung bo dem g_bg* voi ManageBreakEven, hai ham chay tuan tu.)
void ManageSlToTP1() {
    if (!InpSLToTP1AfterTP2 || !InpAllowTrading || rv_InpTP3Only)
        return;
    if (!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED))
        return;

    int cnt = 0;
    for (int i = 0; i < OrdersTotal(); i++) {
        if (!OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
            continue;
        int ty = OrderType();
        if (ty != OP_BUY && ty != OP_SELL)
            continue;
        if (OrderMagicNumber() != InpMagic)
            continue;
        int seq = 0, tpn = 0;
        if (!ParseComment(OrderComment(), seq, tpn))
            continue;
        datetime ot = OrderOpenTime();
        int day = DayOf(ot);
        ulong key = BeKeyOf(day, seq);
        int g = -1;
        for (int k = 0; k < cnt; k++)
            if (g_bgKeys[k] == key) {
                g = k;
                break;
            }
        if (g < 0) {
            if (cnt >= 32)
                continue;
            g = cnt++;
            g_bgKeys[g] = key;
            g_bgSeqs[g] = seq;
            g_bgDays[g] = day;
            g_bgMask[g] = 0;
            g_bgTref[g] = ot;
        }
        g_bgMask[g] |= (1 << (tpn - 1));
    }

    for (int g = 0; g < cnt; g++) {
        bool tp3Open = ((g_bgMask[g] >> 2) & 1) != 0;
        bool tp2Open = ((g_bgMask[g] >> 1) & 1) != 0;
        if (!tp3Open || tp2Open)
            continue; // chua toi luc (TP2 con mo) hoac khong con lenh TP3
        ulong key = g_bgKeys[g];
        if (HasPendingLeg(g_bgSeqs[g], g_bgDays[g], 2))
            continue; // chan TP1/TP2 con dang cho khop (lenh bu): chua toi luc
        if (GlobalVariableCheck(T1Gv(key)))
            continue; // da xu ly (xong hoac bo qua)

        int r = TpClosedByTp(g_bgSeqs[g], 2, g_bgTref[g]);
        if (r == 0) {
            GlobalVariableSet(T1Gv(key), 0);
            Print("OceanRelay SL->TP1: lenh so ", g_bgSeqs[g], " (", g_bgDays[g], ") TP2 dong khong phai do cham TP -> khong doi SL");
            continue;
        }
        double px = 0;
        if (r == 1 && GetTp1Price(g_bgSeqs[g], g_bgDays[g], g_bgTref[g], px) && ApplySlToTp1(g_bgSeqs[g], g_bgDays[g], px)) {
            GlobalVariableSet(T1Gv(key), 1);
            continue;
        }
        if (BeBump(key + T1_KEY_OFFSET) >= BE_MAX_TRY) {
            GlobalVariableSet(T1Gv(key), 0);
            Print("OceanRelay SL->TP1: lenh so ", g_bgSeqs[g], " (", g_bgDays[g], ") bo cuoc sau ", BE_MAX_TRY, " lan thu (",
                  r < 0 ? "khong thay lenh dong TP2 trong lich su" : (px <= 0 ? "khong tim thay gia TP1" : "SL moi khong hop le/bi san tu choi"), ")");
        }
    }
}

void UpdateComment(bool ok) {
    Comment("OceanRelay ", EA_VER, InpAllowTrading ? "  [DANH LENH: BAT]" : "  [CHI THEO DOI]", "\n",
            ok ? "Gateway: OK" : "Gateway: LOI (xem tab Experts)", "\n",
            g_remoteOff ? "NHAN TIN HIEU: TAT TU XA (bat lai tren trang Worker)" : "Nhan tin hieu: BAT", "\n",
            "BreakEven: ", BeLabel(), "\n",
            "SL->TP1 (sau TP2): ", T1Label(), "\n",
            "Bu lenh: ", MakeupLabel(), "\n",
            "Quan ly von: ", RiskLabel(), "\n",
            BlockLabel(), "\n",
            "Tin hieu cuoi: ", g_last);
}