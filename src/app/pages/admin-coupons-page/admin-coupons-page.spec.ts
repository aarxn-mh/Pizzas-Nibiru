import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AdminCouponsPage } from './admin-coupons-page';

describe('AdminCouponsPage', () => {
  let component: AdminCouponsPage;
  let fixture: ComponentFixture<AdminCouponsPage>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AdminCouponsPage],
    }).compileComponents();

    fixture = TestBed.createComponent(AdminCouponsPage);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
