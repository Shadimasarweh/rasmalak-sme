// Ask Rasmalak (blueprint §7, W3b-07): the assistant's fixed replies. The server picks these when
// no model call is needed or allowed; the screen's own text arrives with W3b-07c.
const assistant: Record<string, string> = {
  'reply.greeting': 'أهلًا. اسألني عن النقد والفواتير والذمم والتكاليف أو القواعد التي تنطبق على نشاطك. أجيب فقط من سجلاتك ومن مصادر مراجَعة.',
  'reply.gratitude': 'على الرحب والسعة.',
  'reply.out_of_scope': 'أستطيع المساعدة فقط في إدارة نشاطك: المال والمبيعات والتكاليف والأدوات والدروس والقواعد المراجَعة.',
  'reply.clarify': 'هل توضّح أكثر ما الذي تريد معرفته؟ مثلًا: «قديش الكاش اللي معي؟» أو «أي فواتير متأخرة؟»',
  'reply.ask_hiring': 'لأحسب كم {count, plural, =0 {يكلّف التوظيف} one {يكلّف توظيف شخص واحد} two {يكلّف توظيف شخصين} few {يكلّف توظيف # أشخاص} other {يكلّف توظيف # شخصًا}} وكيف يغيّر نقدك، أحتاج {missing}.',
  'reply.ask_hiring.wage': 'الراتب الشهري لكل شخص',
  'reply.ask_hiring.start_date': 'تاريخ بدء العمل',
  'reply.document_later': 'قراءة المستندات تأتي في إصدار لاحق. اسأل الآن عن سجلاتك.',
  'reply.calculator': 'الحاسبة تحسب هذا بأرقامك أنت وتوضّح كيف وصلت إلى النتيجة.',
  'reply.no_verified_answer': 'لا أستطيع إعطاء إجابة مؤكدة على هذا: لا توجد قاعدة مراجَعة تغطيه بعد. يستطيع مستشار ضريبي أو قانوني مؤهل تأكيد ما ينطبق عليك. تظهر الإرشادات المراجَعة في قسم الامتثال عند نشرها.',
  'reply.needs_facts': 'لمعرفة ما ينطبق عليك، أجب أولًا عن {count, plural, one {هذا السؤال} two {هذين السؤالين} few {هذه الأسئلة} other {هذه الأسئلة}} عن نشاطك: {facts}.',
  'reply.fallback': 'لم أستطع إعطاءك إجابة أتحقق منها من سجلاتك، لذلك لن أعطي إجابة. الأرقام التي اطّلعت عليها مذكورة أدناه.',
  'reply.not_configured': 'المساعد غير مفعّل لمساحة العمل هذه بعد.',
  'reply.tool_denied': 'بعض ما يلزم لهذا خارج ما يسمح به دورك، لذلك تتركه الإجابة.',
  'reply.learning_found': 'هذه الدروس تغطي ذلك:',
  'reply.learning_none': 'لا يوجد درس عن هذا بعد. قسم التعلّم يعرض المتاح.',
  'reply.caveat': 'هذا تقدير من سجلاتك ومن الافتراضات المذكورة، وليس قرارًا نهائيًا.',
  'reply.ssc_not_included': 'الضمان الاجتماعي غير مشمول: لا توجد نسبة مراجَعة له بعد.',
  'action.open_compliance': 'ما الذي ينطبق عليّ',
  'action.open_learn': 'افتح التعلّم',
  'action.open_calculator': 'افتح الحاسبة',
  'action.open_profile': 'أجب في ملف النشاط',
  'action.open_forecast': 'افتح توقّع النقد',
};

export default assistant;
