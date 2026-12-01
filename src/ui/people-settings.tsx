import { useState } from 'react';
import { Chip, Field, Form, Table, type D } from './shared';

const statuses = [{ value: 'true', label: 'Active' }, { value: 'false', label: 'Inactive' }];

export function People({ members, mutate }: { members: D[]; mutate: (op: string, input: D) => Promise<unknown> }) {
    const [email, setEmail] = useState('');
    const member = members.find(person => person.email === email);
    return <section className="panel" aria-label="People">
        <h3>People</h3>
        <p>Purchasing grants and sign-in accounts are separate. Use Assign member roles to restrict a grant before the person signs in.</p>
        <Table heads={['Name', 'Email', 'Capabilities', 'Status', '']}>
            {members.map(person => <tr key={person.id}>
                <td>{person.name}</td><td className="email-cell">{person.email}</td><td>{person.roles.join(', ')}</td>
                <td><Chip>{person.active ? 'Active' : 'Inactive'}</Chip></td>
                <td><button type="button" onClick={() => setEmail(person.email)}>Edit member profile</button></td>
            </tr>)}
        </Table>
        {member ? <>
            <h4>Edit {member.email}</h4>
            <p>Changes to the name or status preserve role grants, scope and buyer limits.</p>
            <Form key={member.email} label="Save member profile" onSubmit={async input => {
                await mutate('member-profile', { email: member.email, name: input.name, active: input.active === 'true' });
                setEmail('');
            }}>
                <Field label="Name" name="name" defaultValue={member.name}/>
                <Field label="Active" name="active" options={statuses} defaultValue={String(member.active)}/>
            </Form>
            <button type="button" onClick={() => setEmail('')}>Cancel profile edit</button>
        </> : <Form label="Add member" onSubmit={input => mutate('member', {
            email: input.email, name: input.name, roles: input.roles.split(',').map((role: string) => role.trim()).filter(Boolean),
            active: input.active === 'true', createOnly: true,
        })}>
            <Field label="Name" name="name"/>
            <Field label="Email" name="email" type="email"/>
            <Field label="Capabilities (comma separated)" name="roles" defaultValue="requester" required={false}/>
            <Field label="Active" name="active" options={statuses} defaultValue="true"/>
        </Form>}
    </section>;
}
