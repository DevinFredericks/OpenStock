'use client';

import { useState } from 'react';
import { Plus } from 'lucide-react';
import MandateForm from '@/components/deploy/MandateForm';

type Opt = { id: string; name: string };

export default function NewMandate(props: { accounts: (Opt & { environment: string })[]; watchlists: Opt[]; profiles: Opt[]; baseCurrency: string; startOpen?: boolean }) {
    const [open, setOpen] = useState(!!props.startOpen);
    return open
        ? <div className="card"><MandateForm {...props} onDone={() => setOpen(false)} /></div>
        : <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Plus /> New mandate</button>;
}
