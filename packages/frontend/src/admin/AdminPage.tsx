// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The site's admin page, for the admin address alone: the dashboard on the window's whole width, with the
// treasury wallet's connection in its head.
import { SegmentedControl } from '@aresrpg/ui'
import { useState } from 'react'

import type { AppCopy } from '../i18n/copy.ts'

import { text } from './admin_parts.tsx'
import { AdminWalletControl } from './AdminWalletControl.tsx'
import { PacksPanel } from './PacksPanel.tsx'
import { OverviewPage } from './OverviewPage.tsx'
import './admin.css'

type AdminTab = 'overview' | 'packs'

const AdminPage = ({ copy }: Readonly<{ copy: AppCopy }>) => {
  const [tab, set_tab] = useState<AdminTab>('overview')
  return (
    <section className="admin-page">
      <header className="admin-page-head">
        <h1>{copy.admin}</h1>
        <SegmentedControl<AdminTab>
          label={copy.admin}
          value={tab}
          on_change={set_tab}
          options={[
            { value: 'overview', label: text(copy.admin_page, 'tab_overview', 'Overview') },
            { value: 'packs', label: 'Card packs' },
          ]}
        />
        <AdminWalletControl />
      </header>
      {tab === 'overview' ? <OverviewPage copy={copy.admin_page} /> : <PacksPanel copy={copy.admin_page} />}
    </section>
  )
}

export default AdminPage
