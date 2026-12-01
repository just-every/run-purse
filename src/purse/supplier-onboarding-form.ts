import { supplierPublicProfile } from './supplier-matching';
import { supplierLinkPage } from './supplier-refresh';
import { date, requireThat, text } from './types';

const classifications = [
    'Individual / sole proprietor', 'C corporation', 'S corporation', 'Partnership',
    'Trust / estate', 'LLC (C corporation)', 'LLC (S corporation)', 'LLC (partnership)', 'Other',
];
const certification = 'Under penalties of perjury, I certify that the number supplied is my correct taxpayer identification number, that my backup withholding declaration is correct, and that I am a U.S. citizen or other U.S. person. Any FATCA exemption code I entered is correct.';
const fields = {
    name: 'Legal name', dba: 'Doing business as (optional)', entityType: 'Business entity type',
    address: 'Business address', contactName: 'Contact name', contactEmail: 'Contact email',
    phone: 'Contact phone (optional)', remitTo: 'Remit-to postal address (optional)',
    paymentTerms: 'Requested payment terms (optional)', tin: 'Taxpayer identification number (TIN)',
    classification: 'Federal tax classification', otherClassification: 'Other classification (if selected)',
    exemptPayee: 'Exempt payee code (optional)', fatca: 'FATCA exemption code (optional)',
    backupWithholding: 'Backup withholding', signer: 'Electronic signature (full name)',
    insuranceExpiry: 'Insurance expiration date', insurance: 'Certificate of insurance',
};
const input = (name: keyof typeof fields, attrs = '') =>
    `<label>${fields[name]}<input name="${name}" ${attrs}></label>`;
const select = (name: keyof typeof fields, choices: string[]) =>
    `<label>${fields[name]}<select name="${name}" required><option value="">Select…</option>${choices.map(choice => `<option>${choice}</option>`).join('')}</select></label>`;
const backupChoices = ['I am not subject to backup withholding', 'I am subject to backup withholding'];

export const onboardingPage = (body: string, status = 200, headers?: Record<string, string>) =>
    supplierLinkPage(body, status, headers, 'Supplier onboarding');

export function onboardingForm() {
    return onboardingPage(`<h1>Supplier onboarding</h1><p>Submit your business details, signed W-9 and certificate of insurance for private review. This link accepts one submission.</p>
    <form method="post" enctype="multipart/form-data" autocomplete="off">
    <fieldset><legend>Business details</legend>
    ${input('name', 'required maxlength="200"')}${input('dba', 'maxlength="200"')}${input('entityType', 'required maxlength="100"')}
    ${input('address', 'required maxlength="500"')}${input('contactName', 'required maxlength="200"')}
    ${input('contactEmail', 'type="email" required maxlength="254"')}${input('phone', 'type="tel" maxlength="100"')}
    ${input('remitTo', 'maxlength="500"')}${input('paymentTerms', 'maxlength="100"')}
    </fieldset>
    <fieldset><legend>W-9 · Request for taxpayer identification number and certification</legend>
    ${input('tin', 'type="password" inputmode="numeric" pattern="[0-9]{9}" maxlength="9" required')}
    ${select('classification', classifications)}${input('otherClassification', 'maxlength="100"')}
    ${input('exemptPayee', 'maxlength="2"')}${input('fatca', 'maxlength="1"')}
    <label><input name="foreignPartners" type="checkbox" value="yes"> The entity has foreign partners, owners or beneficiaries (W-9 line 3b, when applicable).</label>
    ${select('backupWithholding', backupChoices)}
    <p>The IRS does not require your consent to any provision of this document other than the certifications required to avoid backup withholding.</p>
    <label><input name="certified" type="checkbox" value="yes" required> ${certification}</label>
    ${input('signer', 'required maxlength="200"')}
    </fieldset>
    <fieldset><legend>Insurance</legend>
    ${input('insuranceExpiry', 'type="date" required')}
    ${input('insurance', 'type="file" required')}<p>Upload one file up to 1 MB.</p>
    </fieldset>
    <button type="submit">Sign and submit for review</button></form>`);
}

export function readOnboardingForm(form: FormData, at: string) {
    const allowed = new Set([...Object.keys(fields), 'certified', 'foreignPartners']);
    requireThat([...form.keys()].every(key => allowed.has(key) && form.getAll(key).length === 1), 'Use the onboarding form');
    const required = (name: keyof typeof fields, maximum: number) => text(form.get(name), fields[name], maximum);
    const optional = (name: keyof typeof fields, maximum: number) => {
        const value = form.get(name);
        return value == null || value === '' ? '' : required(name, maximum);
    };
    const contactEmail = required('contactEmail', 254).toLowerCase();
    requireThat(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail), 'Use a valid contact email');
    const profile = supplierPublicProfile({
        name: required('name', 200), dba: optional('dba', 200), address: required('address', 500),
        phone: optional('phone', 100), remitTo: optional('remitTo', 500),
        contacts: [{ name: required('contactName', 200), email: contactEmail }],
    });
    const tin = form.get('tin'), classification = required('classification', 100), backupWithholding = required('backupWithholding', 100);
    requireThat(typeof tin === 'string' && /^\d{9}$/.test(tin), 'Enter the nine-digit TIN');
    requireThat(classifications.includes(classification) && backupChoices.includes(backupWithholding), 'Choose a tax classification and backup withholding declaration');
    requireThat(form.get('certified') === 'yes', 'Confirm the W-9 certification');
    const otherClassification = optional('otherClassification', 100);
    requireThat((classification === 'Other') === Boolean(otherClassification), 'Enter the other classification only when Other is selected');
    const exemptPayee = optional('exemptPayee', 2), fatca = optional('fatca', 1).toUpperCase();
    requireThat(!exemptPayee || /^(?:[1-9]|1[0-3])$/.test(exemptPayee), 'Use a valid exempt payee code');
    requireThat(!fatca || /^[A-M]$/.test(fatca), 'Use a valid FATCA exemption code');
    const insurance = form.get('insurance');
    requireThat(insurance instanceof File && insurance.size && insurance.name.trim() && insurance.name.length <= 200 && insurance.type.length <= 150, 'Choose one insurance file');
    requireThat(insurance.size <= 1000000, 'Choose a file up to 1 MB', 413);
    const business = { ...profile, entityType: required('entityType', 100), paymentTerms: optional('paymentTerms', 100) };
    const w9 = { name: profile.name, dba: profile.dba, address: profile.address, classification, otherClassification,
        exemptPayee, fatca, foreignPartners: form.get('foreignPartners') === 'yes', backupWithholding,
        certification, signer: required('signer', 200), signedAt: at };
    const insuranceExpiry = date(form.get('insuranceExpiry'), 'Insurance expiration date');
    // Preserve the TIN only in the encrypted field, even if pasted into another field.
    const unprotectedInputs = [...form.entries()].filter(([name]) => name !== 'tin').map(([, value]) => value);
    requireThat(![...unprotectedInputs, insurance.name].some(value => typeof value === 'string'
        && value.replace(/[\s().-]+/g, '').includes(tin)), 'Keep the TIN in the dedicated TIN field');
    return { business, w9, tin, insurance, insuranceExpiry };
}
