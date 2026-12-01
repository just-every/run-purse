import { requireThat, type Data } from './types';

const vendorHeaders = [
    'Name', 'Address 1', 'Address 2', 'Postal Code', 'City', 'State/Province', 'Country',
    'Phone 1', 'Phone 2', 'Fax', 'Email', 'Comment', 'Contact', 'Url', 'External ID',
    'Payment Terms', 'Shipping Terms', 'Ship Via',
];

export function validateProcurifyVendors(headers: string[], rows: Data[]) {
    requireThat(headers.length === vendorHeaders.length && vendorHeaders.every(header => headers.includes(header)),
        'Expected the Vendors CSV from Procurify → Procure → Vendors → Export CSV');
    requireThat(rows.length > 0, 'The Procurify Vendors export contains no vendor rows');
    for (const [index, row] of rows.entries()) {
        requireThat(row.Name.trim() && row.Name.length <= 2000, `Vendor CSV row ${index + 2}: Name is required (maximum 2000 characters)`);
    }
}

export function procurifyVendorColumn(row: Data, field: string): string {
    switch (field) {
        case 'kind': return 'supplier';
        case 'status': return 'not provided';
        case 'sourceId': return row['External ID'].trim()
            ? 'vendors:external-id:' + row['External ID']
            : 'vendors:name:' + row.Name;
        case 'name': return row.Name;
        case 'address': return [
            row['Address 1'], row['Address 2'], row.City, row['State/Province'], row['Postal Code'], row.Country,
        ].map(value => value.trim()).filter(Boolean).join(', ');
        case 'phone': return row['Phone 1'].trim() || row['Phone 2'].trim();
        case 'email': return row.Email.trim();
        case 'contactName': return row.Contact.trim();
        default: return '';
    }
}
