class sellContract {
    Race: RaceEnum;
    DogSex: DogSexEnum;
    DogName: string;
    BornDate: Date;
    DogChipNumber: string;
    DatePrimoVaccination: Date;
    manOrWoman: string;
    lastName: string;
    firstName: string;
    address: string;
    phoneNumber: string;
    email: string;
    sumReceived: number;
    acompte: number;

    constructor(
        Race: RaceEnum,
        DogSex: DogSexEnum,
        DogName: string,
        BornDate: Date,
        DogChipNumber: string,
        DatePrimoVaccination: Date,
        manOrWoman: string,
        lastName: string,
        firstName: string,
        address: string,
        phoneNumber: string,
        email: string,
        sumReceived: number,
        acompte: number,
    ) {
        this.Race = Race;
        this.DogSex = DogSex;
        this.DogName = DogName;
        this.BornDate = BornDate;
        this.DogChipNumber = DogChipNumber;
        this.DatePrimoVaccination = DatePrimoVaccination;
        this.manOrWoman = manOrWoman;
        this.lastName = lastName;
        this.firstName = firstName;
        this.address = address;
        this.phoneNumber = phoneNumber;
        this.email = email;
        this.sumReceived = sumReceived;
        this.acompte = acompte;
    }
}