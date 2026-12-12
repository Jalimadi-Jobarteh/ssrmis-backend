// Reference data = the departments and services the system needs in order to work at all.
// It is safe to run in production. It only CREATES missing rows and never overwrites an
// administrator's later changes (for example a changed routing).
export const DEPARTMENTS = ["Registry", "Finance", "ICT", "Student Affairs"];

// Same routing as the original frontend.
export const SERVICES = [
  { name: "Transcript request", department: "Registry", description: "Official academic transcript." },
  { name: "Fee clearance", department: "Finance", description: "Confirmation that fees have been paid." },
  { name: "Enrolment letter", department: "Registry", description: "Letter confirming your enrolment." },
  { name: "Complaint", department: "Student Affairs", description: "Submit a complaint to Student Affairs." },
  { name: "ICT support", department: "ICT", description: "Help with portal, email or network problems." },
];

export async function seedReferenceData(db) {
  const deptByName = {};
  for (const name of DEPARTMENTS) {
    deptByName[name] = await db.department.upsert({ where: { name }, update: {}, create: { name } });
  }
  for (const s of SERVICES) {
    await db.service.upsert({
      where: { name: s.name },
      update: {},
      create: { name: s.name, description: s.description, departmentId: deptByName[s.department].id },
    });
  }
  return deptByName;
}
