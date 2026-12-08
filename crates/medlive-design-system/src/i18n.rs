//! Lightweight design-system localizer for shared screens & cards (`en`, `hi`, `bn`).

fn lookup_pair(source: &str) -> Option<(&'static str, &'static str)> {
    Some(match source {
        "Made for India" => ("भारत के लिए निर्मित", "ভারতের জন্য নির্মিত"),
        "Crafted in India" => ("भारत में स्नेह से निर्मित", "ভারতে যত্নে তৈরি"),
        "Open attachment" => ("अटैचमेंट खोलें", "অ্যাটাচমেন্ট খুলুন"),
        "Back" => ("वापस", "ফিরে যান"),
        "About Medlive" => ("Medlive के बारे में", "Medlive সম্পর্কে"),
        "Privacy policy" => ("गोपनीयता नीति", "গোপনীয়তা নীতি"),
        "Terms and conditions" => ("नियम और शर्तें", "নিয়ম ও শর্তাবলি"),
        "What Medlive is" => ("Medlive क्या है", "Medlive কী"),
        "Medlive is a patient application and Medlive Care is the companion workspace for doctors. The service is being developed to help patients discover doctors, request consultations, communicate by audio and chat, and keep relevant medical documents together." => (
            "Medlive रोगियों के लिए ऐप है और Medlive Care डॉक्टरों के लिए। यह सेवा डॉक्टरों से जुड़ने, ऑडियो और चैट परामर्श लेने और मेडिकल दस्तावेज़ सुरक्षित रखने के लिए बनाई गई है।",
            "Medlive রোগীদের অ্যাপ এবং Medlive Care ডাক্তারদের অ্যাপ। এটি ডাক্তার খুঁজতে, অডিও ও চ্যাটে পরামর্শ নিতে এবং মেডিকেল নথি একসাথে সুরক্ষিত রাখতে তৈরি।",
        ),
        "The apps are separate. A patient signs in to Medlive. A doctor signs in to Medlive Care. Consultation records are linked through the service so that only the assigned participants can access the relevant consultation information." => (
            "दोनों ऐप अलग हैं। रोगी Medlive में और डॉक्टर Medlive Care में साइन इन करते हैं। केवल संबंधित रोगी और डॉक्टर ही परामर्श रिकॉर्ड देख सकते हैं।",
            "অ্যাপ দুটি আলাদা। রোগী Medlive-এ এবং ডাক্তার Medlive Care-এ সাইন ইন করেন। কেবল সংশ্লিষ্ট রোগী ও ডাক্তারই পরামর্শের তথ্য দেখতে পারেন।",
        ),
        "How consultations work" => ("परामर्श कैसे काम करता है", "পরামর্শ যেভাবে কাজ করে"),
        "Consultations are designed for audio calls only. The apps do not offer video calling. A separate consultation chat supports text and approved document or image attachments." => (
            "परामर्श केवल सुरक्षित ऑडियो कॉल के लिए बनाए गए हैं। अलग चैट कक्ष में संदेश और मेडिकल रिपोर्ट साझा की जा सकती हैं।",
            "পরামর্শগুলো শুধুমাত্র নিরাপদ অডিও কলের জন্য তৈরি। আলাদা চ্যাটে বার্তা ও মেডিকেল রিপোর্ট শেয়ার করা যায়।",
        ),
        "Patients can browse doctors marked as verified by Medlive, save doctors, request care and manage their health documents. Doctors can manage availability, review assigned requests, record clinical notes and prepare prescriptions." => (
            "रोगी सत्यापित डॉक्टरों से परामर्श कर सकते हैं और स्वास्थ्य दस्तावेज़ सहेज सकते हैं। डॉक्टर उपलब्धता प्रबंधित कर सकते हैं और डिजिटल प्रिस्क्रिप्शन जारी कर सकते हैं।",
            "রোগীরা যাচাইকৃত ডাক্তারদের সাথে পরামর্শ করতে এবং স্বাস্থ্য নথি সংরক্ষণ করতে পারেন। ডাক্তাররা প্রাপ্যতা নিয়ন্ত্রণ ও ডিজিটাল প্রেসক্রিপশন দিতে পারেন।",
        ),
        "A note about emergencies" => ("आपातकाल के बारे में सूचना", "জরুরি অবস্থা সম্পর্কে নোট"),
        "Medlive is not an emergency dispatch service. Do not wait for an app response when someone may be seriously ill or injured. In India, call 112 or go to the nearest emergency department." => (
            "Medlive आपातकालीन एम्बुलेंस सेवा नहीं है। गंभीर स्थिति में ऐप की प्रतीक्षा न करें — भारत में तुरंत 112 पर कॉल करें या नजदीकी अस्पताल जाएँ।",
            "Medlive জরুরি অ্যাম্বুলেন্স পরিষেবা নয়। গুরুতর অবস্থায় অ্যাপের অপেক্ষা না করে ভারতে ১১২ নম্বরে কল করুন বা নিকটতম হাসপাতালে যান।",
        ),
        "Call India's emergency number, 112" => ("भारत के आपातकालीन नंबर 112 पर कॉल करें", "ভারতের জরুরি নম্বর ১১২-তে কল করুন"),
        "1. Information we handle" => ("1. हम कौन-सी जानकारी संभालते हैं", "১. আমরা যে তথ্য পরিচালনা করি"),
        "2. Location and device permissions" => ("2. स्थान और डिवाइस अनुमतियाँ", "২. অবস্থান ও ডিভাইস অনুমতি"),
        "3. How information is used" => ("3. जानकारी का उपयोग कैसे होता है", "৩. তথ্য কীভাবে ব্যবহৃত হয়"),
        "4. Storage and service providers" => ("4. स्टोरेज और सेवा प्रदाता", "৪. স্টোরেজ ও পরিষেবা প্রদানকারী"),
        "5. Who can access information" => ("5. जानकारी कौन देख सकता है", "৫. কারা তথ্য দেখতে পারেন"),
        "Do not upload another person's medical records unless you have explicit legal authority or consent." => (
            "बिना स्पष्ट अनुमति के किसी अन्य व्यक्ति के मेडिकल रिकॉर्ड अपलोड न करें।",
            "স্পষ্ট অনুমতি ছাড়া অন্য কারও মেডিকেল নথি আপলোড করবেন না।",
        ),
        "6. Retention, security and your choices" => ("6. डेटा सुरक्षा और आपके विकल्प", "৬. তথ্য সুরক্ষা ও আপনার পছন্দ"),
        "7. Updates and privacy contact" => ("7. अपडेट और गोपनीयता संपर्क", "৭. আপডেট ও গোপনীয়তা যোগাযোগ"),
        "Material updates to this Privacy Policy are communicated inside the Medlive apps. For privacy or data requests, use the Help & Support screen." => (
            "गोपनीयता नीति के महत्वपूर्ण अपडेट ऐप के भीतर सूचित किए जाते हैं। डेटा अनुरोधों के लिए सहायता केंद्र का उपयोग करें।",
            "গোপনীয়তা নীতির গুরুত্বপূর্ণ আপডেট অ্যাপের মধ্যে জানানো হয়। তথ্যের অনুরোধের জন্য সহায়তা ও সাপোর্ট ব্যবহার করুন।",
        ),
        "1. Acceptance and eligibility" => ("1. स्वीकृति और पात्रता", "১. সম্মতি ও যোগ্যতা"),
        "2. Scope of the service" => ("2. सेवा का दायरा", "২. পরিষেবার পরিধি"),
        "3. Medical decisions and emergencies" => ("3. चिकित्सीय निर्णय और आपातकाल", "৩. চিকিৎসা সিদ্ধান্ত ও জরুরি অবস্থা"),
        "CareCore AI provides structured triage guidance only and is not a substitute for consultation with a qualified doctor." => (
            "CareCore AI केवल प्रारंभिक स्वास्थ्य मार्गदर्शन देता है और योग्य डॉक्टर के परामर्श का विकल्प नहीं है।",
            "CareCore AI কেবল প্রাথমিক স্বাস্থ্য নির্দেশনা দেয় এবং যোগ্য ডাক্তারের পরামর্শের বিকল্প নয়।",
        ),
        "4. Wallet, consultation fees and rewards" => ("4. वॉलेट, परामर्श शुल्क और पुरस्कार", "৪. ওয়ালেট, পরামর্শ ফি ও পুরস্কার"),
        "5. Your responsibilities" => ("5. आपकी जिम्मेदारियाँ", "৫. আপনার দায়িত্বসমূহ"),
        "6. Availability and limitations" => ("6. उपलब्धता और सीमाएँ", "৬. প্রাপ্যতা ও সীমাবদ্ধতা"),
        "7. Account suspension and support" => ("7. खाता निलंबन और सहायता", "৭. অ্যাকাউন্ট স্থগিত ও সহায়তা"),
        "Document version 1.0 · December 2026. Reach out via Help & Support for questions or corrections." => (
            "दस्तावेज़ संस्करण 1.0 · दिसंबर 2026। प्रश्नों के लिए सहायता केंद्र से संपर्क करें।",
            "নথি সংস্করণ ১.০ · ডিসেম্বর ২০২৬। প্রশ্নের জন্য সহায়তা ও সাপোর্টে যোগাযোগ করুন।",
        ),

        // Live Audio Transcriber Card
        "Live Audio Transcriber" => ("लाइव ऑडियो ट्रांसक्राइबर", "লাইভ অডিও ট্রান্সক্রাইবার"),
        "Resume" => ("जारी रखें", "পুনরায় চালু"),
        "Pause" => ("रोकें", "বিরতি"),
        "English" => ("अंग्रेज़ी", "ইংরেজি"),
        "Speak naturally in English, বাংলা, or हिन्दी. Each doctor and patient sentence appears here in real time." => (
            "अंग्रेज़ी, हिन्दी या বাংলা में स्वाभाविक रूप से बोलें। डॉक्टर और रोगी का हर वाक्य यहाँ रीयल टाइम में दिखेगा।",
            "ইংরেজি, বাংলা বা হিন্দিতে স্বাভাবিকভাবে কথা বলুন। ডাক্তার ও রোগীর প্রতিটি বাক্য এখানে রিয়েল টাইমে দেখা যাবে।",
        ),
        "No live audio speech segments were recorded during this consultation." => (
            "इस परामर्श के दौरान कोई लाइव ऑडियो वाक्य रिकॉर्ड नहीं हुआ।",
            "এই পরামর্শের সময় কোনো লাইভ অডিও অংশ রেকর্ড হয়নি।",
        ),
        "Conversation Summary" => ("बातचीत का सारांश", "কথোপকथনের সারসংক্ষেপ"),
        "Chief Concern" => ("मुख्य समस्या", "প্রধান সমস্যা"),
        "Summarizing conversation…" => ("सारांश तैयार हो रहा है…", "সারসংক্ষেপ তৈরি হচ্ছে…"),
        "Generate Conversation Summary" => ("बातचीत का सारांश बनाएँ", "কথোপকथনের সারসংক্ষেপ তৈরি করুন"),
        "EN" => ("अंग्रेज़ी", "EN"),

        // Help & Support Page
        "Help & Support" => ("सहायता और समर्थन", "সহায়তা ও সাপোর্ট"),
        "Frequently asked questions" => ("अक्सर पूछे जाने वाले प्रश्न", "সচরাচর জিজ্ঞাসিত প্রশ্ন"),
        "For Doctors" => ("डॉक्टरों के लिए", "ডাক্তারদের জন্য"),
        "For Patients" => ("रोगियों के लिए", "রোগীদের জন্য"),
        "Contact support" => ("सहायता से संपर्क करें", "সাপোর্টে যোগাযোগ করুন"),
        "What do you need help with?" => ("आपको किस विषय में सहायता चाहिए?", "আপনার কী বিষয়ে সাহায্য প্রয়োজন?"),
        "Account and sign-in" => ("खाता और साइन-इन", "অ্যাকাউন্ট ও সাইন-ইন"),
        "Consultation or audio call" => ("परामर्श या ऑडियो कॉल", "পরামর্শ বা অডিও কল"),
        "Medical records or prescription" => ("मेडिकल रिकॉर्ड या प्रिस्क्रिप्शन", "মেডিকেল রেকর্ড বা প্রেসক্রিপশন"),
        "Doctor profile or verification" => ("डॉक्टर प्रोफ़ाइल या सत्यापन", "ডাক্তার প্রোফাইল বা যাচাইকরণ"),
        "Billing or payment" => ("बिलिंग या भुगतान", "বিলিং বা পেমেন্ট"),
        "Privacy or data request" => ("गोपनीयता या डेटा अनुरोध", "গোপনীয়তা বা ডেটা অনুরোধ"),
        "Other" => ("अन्य", "অন্যান্য"),
        "Subject" => ("विषय", "বিষয়"),
        "A short description" => ("संक्षिप्त विवरण", "সংক্ষিপ্ত বিবরণ"),
        "Message" => ("संदेश", "বার্তা"),
        "Describe the issue and include the steps that led to it." => (
            "समस्या का विवरण लिखें।",
            "সমস্যাটি বিস্তারিতভাবে লিখুন।",
        ),
        "Sending request…" => ("अनुरोध भेजा जा रहा है…", "অনুরোধ পাঠানো হচ্ছে…"),
        "Send support request" => ("सहायता अनुरोध भेजें", "সাপোর্ট অনুরোধ পাঠান"),
        "For urgent medical problems" => ("तत्काल चिकित्सा समस्याओं के लिए", "জরুরি চিকিৎসা সমস্যার জন্য"),
        "Contact us is not an emergency service. Call 112 in India or seek immediate local emergency care." => (
            "सहायता केंद्र आपातकालीन सेवा नहीं है। भारत में तुरंत 112 पर कॉल करें।",
            "সাপোর্ট কোনো জরুরি পরিষেবা নয়। ভারতে এখনই ১১২-তে কল করুন।",
        ),
        "Call 112" => ("112 पर कॉल करें", "১১২ কল করুন"),
        "How do MedLive Wallet & instant doctor calls work?" => (
            "MedLive वॉलेट और तुरंत डॉक्टर कॉल कैसे काम करते हैं?",
            "MedLive ওয়ালেট ও তাৎক্ষণিক ডাক্তার কল কীভাবে কাজ করে?",
        ),
        "Add money to your MedLive Wallet from Profile -> Wallet before placing a paid call. Standard doctor audio consultations deduct ₹200 when a doctor connects, and automatically refund ₹200 back to your wallet if a request is cancelled or unanswered." => (
            "कॉल करने से पहले प्रोफ़ाइल -> वॉलेट से पैसे जोड़ें। डॉक्टर जुड़ने पर ₹200 कटते हैं और उत्तर न मिलने पर ₹200 स्वतः वापस आ जाते हैं।",
            "কল করার আগে প্রোফাইল -> ওয়ালেট থেকে টাকা যোগ করুন। ডাক্তার যুক্ত হলে ₹২০০ কাটা হয় এবং উত্তর না মিললে স্বয়ংক্রিয়ভাবে ফেরত আসে।",
        ),
        "How does Walk&Earn pay coins and real money?" => (
            "Walk&Earn कॉइन और पैसे कैसे देता है?",
            "Walk&Earn কীভাবে কয়েন ও টাকা দেয়?",
        ),
        "Allow activity recognition permission, tap Walk&Earn on Home, and sync your daily steps. You earn 20 coins per 1,000 steps (10 coins = ₹1.00). Redeem coins instantly into MedLive Wallet (min 50 coins) or request a UPI/Bank payout (min 200 coins)." => (
            "कदम अनुमति दें और होम पर Walk&Earn खोलकर दैनिक कदम सिंक करें। हर 1,000 कदम पर 20 कॉइन (10 कॉइन = ₹1) मिलते हैं जिन्हें वॉलेट या UPI/बैंक में रिडीम किया जा सकता है।",
            "ধাপের অনুমতি দিয়ে হোমের Walk&Earn থেকে দৈনিক ধাপ সিঙ্ক করুন। প্রতি ১,০০০ ধাপে ২০ কয়েন (১০ কয়েন = ₹১) পান যা ওয়ালেট বা UPI/ব্যাংকে রিডিম করা যায়।",
        ),
        "What can I ask CareCore AI?" => (
            "मैं CareCore AI से क्या पूछ सकता/सकती हूँ?",
            "আমি CareCore AI-কে কী জিজ্ঞাসা করতে পারি?",
        ),
        "Tap Ask CareCore AI on the Home bar to describe symptoms or medicines in plain words. CareCore AI guides urgency, recommends the right specialist (e.g. Cardiology, Dermatology, General Medicine), and helps you connect faster." => (
            "होम बार पर CareCore AI टैप कर लक्षण या स्वास्थ्य प्रश्न पूछें। यह तात्कालिकता और सही विशेषज्ञ की सलाह देता है।",
            "হোম বার থেকে CareCore AI ট্যাপ করে উপসর্গ বা স্বাস্থ্য প্রশ্ন লিখুন। এটি জরুরিত্ব ও সঠিক বিশেষজ্ঞ নির্বাচন করতে সাহায্য করে।",
        ),
        "Where are my Prescriptions & Medical Vault files stored?" => (
            "मेरे प्रिस्क्रिप्शन और मेडिकल वॉल्ट फ़ाइलें कहाँ सहेजी जाती हैं?",
            "আমার প্রেসক্রিপশন ও মেডিকেল ভল্টের ফাইল কোথায় সংরক্ষিত থাকে?",
        ),
        "All doctor-issued digital prescriptions and uploaded lab reports live securely under Health records -> Medical Vault with encrypted private storage accessible only to you and the treating doctor." => (
            "सभी प्रिस्क्रिप्शन दस्तावेज़ और रिपोर्ट स्वास्थ्य रिकॉर्ड -> मेडिकल वॉल्ट में सुरक्षित रहते हैं।",
            "সব প্রেসক্রিপশন নথি ও রিপোর্ট স্বাস্থ্য রেকর্ড -> মেডিকেল ভল্টে সুরক্ষিত থাকে।",
        ),
        "What if I have an emergency?" => (
            "यदि कोई चिकित्सा आपातकाल हो तो क्या करें?",
            "জরুরি চিকিৎসা অবস্থায় কী করব?",
        ),
        "Email support directly" => (
            "सीधे सहायता टीम को ईमेल करें",
            "সরাসরি সাপোর্ট টিমকে ইমেইল করুন",
        ),
        "Medlive is not an ambulance or physical emergency room. For chest pain, breathing trouble, severe bleeding or unconsciousness, immediately call 112 in India or visit the nearest hospital." => (
            "Medlive एम्बुलेंस सेवा नहीं है। सीने में दर्द, सांस लेने में कठिनाई या गंभीर स्थिति में तुरंत 112 पर कॉल करें।",
            "Medlive অ্যাম্বুলেন্স পরিষেবা নয়। বুকে ব্যথা, শ্বাসকষ্ট বা গুরুতর অবস্থায় এখনই ১১২ নম্বরে কল করুন।",
        ),
        _ => return None,
    })
}

pub(crate) fn ui_tr<'a>(language: &str, source: &'a str) -> &'a str {
    match language {
        "hi" => lookup_pair(source).map(|(hi, _)| hi).unwrap_or(source),
        "bn" => lookup_pair(source).map(|(_, bn)| bn).unwrap_or(source),
        _ => source,
    }
}
