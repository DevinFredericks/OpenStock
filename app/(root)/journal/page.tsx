import { NotebookPen } from 'lucide-react';
import ComingSoon from '@/components/terminal/ComingSoon';

export default function JournalPage() {
    return (
        <ComingSoon
            title="Investment Journal"
            sub="Decisions, reasons and lessons, linked to instruments and plans"
            phase="Phase 4"
            icon={NotebookPen}
            items={[
                'Write entries tied to an instrument, plan or position',
                'Search past research and journal entries as a personal knowledge base',
                'Track how past plans and recommendations actually performed',
            ]}
        />
    );
}
