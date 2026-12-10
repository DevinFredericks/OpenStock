import { Newspaper } from 'lucide-react';
import ComingSoon from '@/components/terminal/ComingSoon';

export default function BriefingsPage() {
    return (
        <ComingSoon
            title="Daily Briefings"
            sub="A personalised morning briefing on your portfolio and plans"
            phase="Phase 3"
            icon={Newspaper}
            items={[
                'Generate a briefing each market day (scheduled through Inngest)',
                'Cover positions needing attention, plans near entry, and news on what you hold',
                'Keep every past briefing so you can see what was said and when',
            ]}
        />
    );
}
