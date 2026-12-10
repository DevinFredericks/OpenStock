import { Sparkles } from 'lucide-react';
import ComingSoon from '@/components/terminal/ComingSoon';

export default function ResearchPage() {
    return (
        <ComingSoon
            title="AI Research"
            sub="Instrument research with interchangeable AI providers"
            phase="Phase 3"
            icon={Sparkles}
            items={[
                'Run research on an instrument with Gemini or a local Ollama model, chosen in Settings',
                'Save each result as a dated research record linked to the instrument and plan',
                'Show which provider and model wrote each record, and the sources it used',
            ]}
        />
    );
}
