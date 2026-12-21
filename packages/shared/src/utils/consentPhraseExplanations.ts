import type { ExplanationLocale } from "../language/explanationLanguage";

import type { ContextualLookupStreamHandlers } from "../contextualLookup/contracts";

export const consentSamplePhrase = "spill the beans";

// Authored English study material, not UI copy.
export const consentSampleChapter = {
  number: "Chapter 1",
  heading: "The surprise",
  opening:
    "Leo hid the birthday cake on the top shelf. His sister had already hung the paper lanterns.",
  quoteStart: "“Don’t ",
  quoteEnd: " before Maya gets here,” he said.",
  ending: "Just then, they heard a key turn in the lock.",
};

export const consentSampleQuestion =
  "Can you give me another example I can use with friends?";

// Use the real conversation controller without a transport, credentials, or storage.
export const consentSampleQuestions = {
  streamTurn(_request: unknown, { onEvent }: ContextualLookupStreamHandlers) {
    const timer = setTimeout(() => {
      onEvent({
        type: "chunk",
        content:
          "“Don’t spill the beans about our weekend plans. We want to surprise Ben!”",
      });
      onEvent({ type: "done" });
    }, 350);
    return () => clearTimeout(timer);
  },
};

export type ConsentPhraseExplanationStyle = "default" | "simple" | "deep";

// Sample teaching content, not interface translations. The learner is studying
// English in this passage; only Deep Dive uses their explanation language.
const english = {
  default:
    "**Spill the beans** means **to reveal a secret**. The cake and lanterns are clues: Leo and his sister are planning a surprise party for Maya. Leo is asking his sister not to give that away before Maya arrives.\n\nThe phrase isn’t about actual beans. In this scene, **spilling the beans** would mean telling Maya about the party.",
  simple: "It means **tell a secret**. Don’t tell Maya about the party yet.",
};

const deepDive: Record<ExplanationLocale, string> = {
  "en-US":
    "**Spill the beans** is an informal way to say **reveal a secret**, sometimes by accident or too soon. Leo wants his sister to keep the party a surprise, so he tells her not to spill the beans.\n\n**Another example:** “I almost spilled the beans about your gift.”",
  "zh-CN":
    "**spill the beans** 是一个口语习语，意思是**泄露秘密**，比如不小心说漏了嘴。Leo 想给 Maya 一个惊喜，所以提醒姐姐先别告诉她派对的事。\n\n**再看一个例子：** “I almost spilled the beans about your gift.” 意思是「我差点把给你准备礼物的事说漏嘴了」。",
  "zh-TW":
    "**spill the beans** 是個口語慣用語，意思是**洩漏祕密**，像是不小心說溜了嘴。Leo 想給 Maya 一個驚喜，所以提醒姊姊先別告訴她派對的事。\n\n**再看一個例子：** “I almost spilled the beans about your gift.” 意思是「我差點說溜嘴，讓你知道我準備了禮物」。",
  "ja-JP":
    "**spill the beans** は「**秘密をばらす**」というくだけた表現です。うっかり口を滑らせたときにも使います。ここでは、レオがサプライズパーティーのことをマヤにまだ言わないで、と姉に頼んでいます。\n\n**別の例：** “I almost spilled the beans about your gift.” は「君へのプレゼントのこと、うっかり言いそうになった」という意味です。",
  "ko-KR":
    "**spill the beans**는 **비밀을 말해 버리다**라는 뜻의 구어 표현이에요. 무심코 비밀을 털어놓을 때도 쓸 수 있어요. 여기서는 레오가 깜짝 파티를 준비했으니 마야에게 아직 말하지 말아 달라고 누나에게 부탁해요.\n\n**다른 예:** “I almost spilled the beans about your gift.”는 ‘네 선물 얘기를 나도 모르게 할 뻔했어’라는 뜻이에요.",
  "es-419":
    "**Spill the beans** es una expresión informal que significa **revelar un secreto**, a veces sin querer o antes de tiempo. Leo le pide a su hermana que no le cuente a Maya lo de la fiesta sorpresa.\n\n**Otro ejemplo:** “I almost spilled the beans about your gift” significa «Casi te cuento lo de tu regalo».",
  "pt-BR":
    "**Spill the beans** é uma expressão informal que significa **revelar um segredo**, às vezes sem querer ou antes da hora. Leo pede à irmã que ainda não conte à Maya sobre a festa surpresa.\n\n**Outro exemplo:** “I almost spilled the beans about your gift” quer dizer “Quase deixei escapar a história do seu presente”.",
  "fr-FR":
    "**Spill the beans** est une expression familière qui signifie **révéler un secret**, parfois sans le vouloir ou trop tôt. Léo demande à sa sœur de ne pas encore parler à Maya de la fête surprise.\n\n**Autre exemple :** “I almost spilled the beans about your gift” veut dire « J’ai failli te parler de ton cadeau. »",
  "de-DE":
    "**Spill the beans** bedeutet umgangssprachlich **ein Geheimnis ausplaudern**. Manchmal rutscht es einem einfach heraus. Leo bittet seine Schwester, Maya noch nichts von der Überraschungsparty zu verraten.\n\n**Ein anderes Beispiel:** “I almost spilled the beans about your gift” heißt „Ich hätte dir beinahe schon von deinem Geschenk erzählt.“",
  "ru-RU":
    "**Spill the beans** — разговорное выражение, которое значит **выдать секрет**, иногда случайно или раньше времени. Лео просит сестру пока не рассказывать Майе о вечеринке-сюрпризе.\n\n**Другой пример:** “I almost spilled the beans about your gift” можно перевести как «Я чуть не проболтался о твоём подарке».",
  "ar-SA":
    "التعبير الدارج **spill the beans** يعني **إفشاء سرّ**، وقد يحدث ذلك من دون قصد أو قبل الأوان. هنا يطلب ليو من أخته ألّا تخبر مايا بحفلة المفاجأة بعد.\n\n**مثال آخر:** جملة «I almost spilled the beans about your gift» تعني «كدتُ أفشي سرّ هديتك».",
  "hi-IN":
    "**spill the beans** एक बोलचाल का मुहावरा है। इसका मतलब है **कोई राज़ खोल देना**, कभी गलती से या समय से पहले। यहाँ लियो अपनी बहन से कह रहा है कि वह माया को अभी सरप्राइज़ पार्टी के बारे में न बताए।\n\n**एक और उदाहरण:** “I almost spilled the beans about your gift.” यानी “मैं तुम्हारे तोहफ़े का राज़ लगभग खोल ही देता।”",
  "id-ID":
    "**Spill the beans** adalah ungkapan sehari-hari yang berarti **membocorkan rahasia**, kadang tanpa sengaja atau terlalu cepat. Leo meminta saudara perempuannya agar belum memberi tahu Maya tentang pesta kejutan itu.\n\n**Contoh lain:** “I almost spilled the beans about your gift” berarti “Aku hampir keceplosan soal hadiahmu.”",
  "vi-VN":
    "**Spill the beans** là một thành ngữ thân mật, nghĩa là **tiết lộ bí mật**, đôi khi vì lỡ lời hoặc nói ra quá sớm. Leo nhờ chị mình đừng kể cho Maya về bữa tiệc bất ngờ vội.\n\n**Ví dụ khác:** “I almost spilled the beans about your gift” nghĩa là “Suýt nữa mình lỡ miệng kể về món quà của bạn.”",
  "th-TH":
    "**spill the beans** เป็นสำนวนไม่เป็นทางการที่แปลว่า **เปิดเผยความลับ** บางครั้งก็หมายถึงเผลอหลุดปาก ลีโอบอกพี่สาวว่าอย่าเพิ่งให้มายารู้เรื่องงานเลี้ยงเซอร์ไพรส์\n\n**อีกตัวอย่าง:** “I almost spilled the beans about your gift.” แปลว่า “ฉันเกือบหลุดปากเรื่องของขวัญของคุณแล้ว”",
};

export function getConsentPhraseExplanation(
  style: ConsentPhraseExplanationStyle,
  locale: ExplanationLocale,
): string {
  return style === "deep" ? deepDive[locale] : english[style];
}
