import { NextResponse } from 'next/server';
import { generateWithGeminiFailover, resolveApiKey } from '@/lib/gemini';

export async function POST(req: Request) {
  try {
    const { text } = await req.json();

    if (!text) {
      return NextResponse.json({ error: 'គ្មានអត្ថបទសម្រាប់បកប្រែទេ' }, { status: 400 });
    }

    const apiKey = resolveApiKey(undefined, process.env.GEMINI_API_KEY);
    if (!apiKey) {
      return NextResponse.json({ error: 'GEMINI_API_KEY មិនទាន់បានកំណត់ទេ' }, { status: 400 });
    }

    const prompt = `អ្នកគឺជាអ្នកជំនាញបកប្រែភាសា។ សូមបកប្រែអត្ថបទខាងក្រោមនេះទៅជាភាសាខ្មែរឱ្យបានត្រឹមត្រូវ តាមបរិបទ និងងាយយល់បំផុត។ កុំឆ្លើយអ្វីផ្សេងក្រៅពីលទ្ធផលបកប្រែ៖\n\n${text}`;

    const result = await generateWithGeminiFailover(apiKey, prompt, {}, 'Translate route', 1);
    const translatedText = result.response.text();

    return NextResponse.json({ translation: translatedText }, { status: 200 });
  } catch (error: any) {
    console.error('Translation error:', error);
    return NextResponse.json({ error: 'បរាជ័យក្នុងការបកប្រែ៖ ' + (error?.message || 'Server error') }, { status: 500 });
  }
}
